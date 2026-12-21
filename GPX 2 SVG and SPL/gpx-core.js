// Pure GPX logic shared by the converter page and the tests: parsing, the pixel
// layouts of both graphics, SPL generation and pause removal. Nothing in here
// touches the page, so it runs unchanged in the browser and in Node.

const EARTH_RADIUS_KM = 6371.0;
const ROUTE_MAX_WIDTH = 1920;
const ROUTE_MAX_HEIGHT = 1080;

const radians = degrees => degrees * (Math.PI / 180);

// --- Parsing ---

// Convert GPX <trkpt>/<rtept> elements into { lat, lon, time, ele } objects
function parseTrackPoints(gpxTrackPoints) {
    const points = Array.from(gpxTrackPoints, element => {
        const timeNode = Array.from(element.children).find(child => child.localName === 'time' && child.namespaceURI === element.namespaceURI);
        const eleNode = element.getElementsByTagName('ele')[0];

        return {
            lat: parseFloat(element.getAttribute('lat')),
            lon: parseFloat(element.getAttribute('lon')),
            time: timeNode ? parseGpxTime(timeNode.textContent) : null,
            ele: eleNode ? parseFloat(eleNode.textContent) : NaN
        };
    });

    fillMissingElevations(points);

    return points;
}

// Fill missing or invalid elevations from the nearest valid neighbour, so they do
// not draw spikes down to 0 m (and stretch the profile's vertical scale).
function fillMissingElevations(points) {
    let lastValid = NaN;
    for (const point of points) {
        if (Number.isFinite(point.ele)) lastValid = point.ele;
        else point.ele = lastValid;
    }
    lastValid = NaN;
    for (let i = points.length - 1; i >= 0; i--) {
        if (Number.isFinite(points[i].ele)) lastValid = points[i].ele;
        else points[i].ele = Number.isFinite(lastValid) ? lastValid : 0;
    }
}

// Accept GPX date-time text, not the loose formats JavaScript's Date also parses.
function parseGpxTime(text) {
    const value = text.trim();
    const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.exec(value);
    if (!parts) return null;

    const [year, month, day] = parts.slice(1, 4).map(Number);
    const calendar = new Date(0);
    calendar.setUTCFullYear(year, month - 1, day);
    if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;

    // GPS times without an explicit offset are read as UTC, consistently across devices.
    const time = new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + 'Z');
    return Number.isFinite(time.getTime()) ? time : null;
}

// Why the points cannot be animated, or '' when their timestamps are usable
function getTimingProblem(trackPoints) {
    if (trackPoints.some(point => !point.time || !Number.isFinite(point.time.getTime()))) {
        return 'SPL animation needs a valid timestamp at every point. Export a recorded activity as GPX rather than a planned route. SVG downloads still work.';
    }
    for (let i = 1; i < trackPoints.length; i++) {
        if (trackPoints[i].time < trackPoints[i - 1].time) {
            return 'SPL animation needs timestamps in chronological order. Export the recording again or select a single recording. SVG downloads still work.';
        }
    }
    if (trackPoints.length < 2 || trackPoints[0].time.getTime() === trackPoints[trackPoints.length - 1].time.getTime()) {
        return 'SPL animation needs at least two different timestamps. SVG downloads still work.';
    }
    return '';
}

// --- Time and distance ---

function elapsedSeconds(time, startTime) {
    return (time - startTime) / 1000;
}

function frameAtSeconds(seconds, frameRate) {
    return Math.round(seconds * frameRate);
}

// Great-circle (haversine) distance in km
function distanceInKm(lat1, lon1, lat2, lon2) {
    const dlat = radians(lat2 - lat1);
    const dlon = radians(lon2 - lon1);
    const a = Math.sin(dlat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dlon / 2) ** 2;

    return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Distance in km from the previous point to each point (0 for the first one)
function segmentDistancesKm(trackPoints) {
    return trackPoints.map((point, i) => (i > 0 ? distanceInKm(trackPoints[i - 1].lat, trackPoints[i - 1].lon, point.lat, point.lon) : 0));
}

// Distance in km from the start to each point
function cumulativeDistancesKm(trackPoints) {
    let total = 0;
    return segmentDistancesKm(trackPoints).map(km => (total += km));
}

function minMax(values) {
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
        if (value < min) min = value;
        if (value > max) max = value;
    }
    return { min, max };
}

// --- Layouts ---
//
// DaVinci Resolve (Fusion) moves the dot along the imported SVG path by a
// displacement in 0..1 that is measured along the path's *drawn* length. Each SPL
// key therefore has to hold the arc-length fraction of the drawn polyline at the
// vertex of that track point. To guarantee this, the SVG and the SPL of each
// graphic are built from the same layout function, and the SPL fraction is
// computed from the pixel lengths of exactly that polyline.

// Arc-length fraction (0..1) of the polyline at each vertex
function arcLengthFractions(xs, ys) {
    let length = 0;
    const cumulative = xs.map((x, i) => (i > 0 ? (length += Math.hypot(x - xs[i - 1], ys[i] - ys[i - 1])) : 0));

    return cumulative.map(value => (length > 0 ? value / length : 0));
}

// Pixel layout of the route. Uses an equirectangular projection around the
// track's mid latitude, so east-west and north-south distances share one scale
// (raw degrees would stretch east-west segments by 1/cos(latitude)). The route
// is fitted into ROUTE_MAX_WIDTH x ROUTE_MAX_HEIGHT.
function computeRouteLayout(trackPoints) {
    const lat = minMax(trackPoints.map(point => point.lat));
    const lon = minMax(trackPoints.map(point => point.lon));
    const lonScale = Math.cos(radians((lat.min + lat.max) / 2));
    const latRange = lat.max - lat.min;
    const lonRange = (lon.max - lon.min) * lonScale;
    const scale = Math.min(ROUTE_MAX_WIDTH / lonRange, ROUTE_MAX_HEIGHT / latRange);
    const width = lonRange && Number.isFinite(scale) ? lonRange * scale : 1;
    const height = latRange && Number.isFinite(scale) ? latRange * scale : 1;
    const x = trackPoints.map(point => (lonRange ? (point.lon - lon.min) * lonScale * scale : width / 2));
    const y = trackPoints.map(point => (latRange ? height - (point.lat - lat.min) * scale : height / 2));

    return { width, height, x, y };
}

// Pixel layout of the elevation profile: x is the travelled distance scaled to the
// graph width, y is the elevation scaled to the graph height.
function computeElevationLayout(trackPoints, svgWidth, svgHeight) {
    let ele = minMax(trackPoints.map(point => point.ele));
    if (!Number.isFinite(ele.min) || !Number.isFinite(ele.max)) ele = { min: 0, max: 0 };
    const eleRange = ele.max - ele.min || 1;
    const cumulativeKm = cumulativeDistancesKm(trackPoints);
    const totalDistanceKm = cumulativeKm[cumulativeKm.length - 1] || 0;
    const x = cumulativeKm.map(km => (totalDistanceKm > 0 ? (svgWidth * km) / totalDistanceKm : 0));
    const y = trackPoints.map(point => svgHeight - (point.ele - ele.min) * (svgHeight / eleRange));

    return { x, y, minEle: ele.min, maxEle: ele.max, eleRange, totalDistanceKm };
}

// --- SPL ---

// Video frame of every point: from its timestamp, or from precomputed (pause-compressed) frames
function splFrames(trackPoints, frameRate, compressedFrames = null) {
    if (compressedFrames) return compressedFrames;

    return trackPoints.map(point => frameAtSeconds(elapsedSeconds(point.time, trackPoints[0].time), frameRate));
}

// Build DFSP content: one "frame fraction" key per track point
function buildSPL(frames, fractions) {
    return ['DFSP', ...frames.map((frame, i) => `${frame} ${fractions[i]}`)].join('\n');
}

// Route SPL: each key is the arc-length fraction of the drawn route polyline
function generateSPL(trackPoints, frameRate, compressedFrames = null) {
    const { x, y } = computeRouteLayout(trackPoints);

    return buildSPL(splFrames(trackPoints, frameRate, compressedFrames), arcLengthFractions(x, y));
}

// Elevation SPL: each key is the arc-length fraction of the drawn elevation
// polyline. Steep sections are longer on screen, so the dot covers more of the
// curve there. svgWidth and svgHeight must match the ones used for the SVG.
function generateElevationSPL(trackPoints, frameRate, svgWidth, svgHeight, compressedFrames = null) {
    const { x, y } = computeElevationLayout(trackPoints, svgWidth, svgHeight);

    return buildSPL(splFrames(trackPoints, frameRate, compressedFrames), arcLengthFractions(x, y));
}

// --- Pause removal ---

// Interval in seconds before every point (0 for the first), with every recording
// gap longer than gapThresholdSec shrunk to the average of the intervals around
// it. Working on intervals rather than shifted absolute times keeps the threshold
// comparisons exact (a 1 s gap is never "longer" than 1 s by rounding noise).
function smoothedIntervals(originalTimes, gapThresholdSec) {
    const intervals = originalTimes.map((time, i) => (i > 0 ? time - originalTimes[i - 1] : 0));
    if (!(gapThresholdSec > 0)) return intervals;

    for (let i = 1; i < intervals.length; i++) {
        if (intervals[i] <= gapThresholdSec) continue;
        const before = i >= 2 ? intervals[i - 1] : intervals[i]; // already smoothed
        const after = intervals[i + 1]; // not smoothed yet; undefined after the last point
        const target = after > 0 ? (before + after) / 2 : before;
        if (target < intervals[i]) intervals[i] = target;
    }
    return intervals;
}

// Runs of points that moved less than idleDistanceKm for at least minIdleSec.
// Each run is { start, end, duration } with start/end as inclusive point indices.
function findIdleSegments(times, intervals, distancesKm, idleDistanceKm, minIdleSec) {
    const segments = [];
    let start = null;
    let idleTime = 0;
    const close = end => {
        const duration = times[end] - times[start];
        if (idleTime >= minIdleSec && duration > 0) segments.push({ start, end, duration });
        start = null;
        idleTime = 0;
    };

    for (let i = 1; i < times.length; i++) {
        if (distancesKm[i] < idleDistanceKm) {
            if (start === null) start = i;
            idleTime += intervals[i];
        } else if (start !== null) {
            close(i - 1);
        }
    }
    if (start !== null) close(times.length - 1);

    return segments;
}

// Remove the idle segments from the timeline: points inside a segment all get the
// segment's start time, later points move earlier by the removed durations.
function removeSegments(times, segments) {
    let removed = 0;
    let next = 0;

    return times.map((time, i) => {
        while (next < segments.length && i > segments[next].end) removed += segments[next++].duration;
        const segment = segments[next];
        return segment && i >= segment.start ? times[segment.start] - removed : time - removed;
    });
}

// Frame of every point after removing pauses (stretches with negligible movement
// lasting at least pauseThreshold seconds) and shrinking long recording gaps.
// Returns the frames and the remaining duration in seconds.
function computeCompressedFrames(trackPoints, frameRate, pauseThreshold, distanceThreshold, timeGapThreshold) {
    if (trackPoints.length === 0) return { compressedFrames: [], newDuration: 0 };

    const distanceMeters = parseFloat(distanceThreshold);
    const idleDistanceKm = isNaN(distanceMeters) ? 0 : distanceMeters / 1000;
    const startTime = trackPoints[0].time;
    const intervals = smoothedIntervals(
        trackPoints.map(point => elapsedSeconds(point.time, startTime)),
        parseFloat(timeGapThreshold)
    );
    let elapsed = 0;
    const times = intervals.map(interval => (elapsed += interval));
    const segments = findIdleSegments(times, intervals, segmentDistancesKm(trackPoints), idleDistanceKm, parseFloat(pauseThreshold));
    const removedTotal = segments.reduce((sum, segment) => sum + segment.duration, 0);

    return {
        compressedFrames: removeSegments(times, segments).map(time => frameAtSeconds(time, frameRate)),
        newDuration: times[times.length - 1] - removedTotal
    };
}

// --- Formatting ---

// Format a duration as HH-MM-SS-cc (cc = hundredths of a second)
function formatDuration(durationInSeconds) {
    const hours = Math.floor(durationInSeconds / 3600);
    const minutes = Math.floor((durationInSeconds % 3600) / 60);
    const seconds = Math.floor(durationInSeconds % 60);
    const hundredths = Math.floor((durationInSeconds - Math.floor(durationInSeconds)) * 100);

    return [hours, minutes, seconds, hundredths].map(part => String(part).padStart(2, '0')).join('-');
}

// A colour 1 % darker than the given #rrggbb, so the dot is a separate fill in Resolve
function generateSlightlyDifferentColor(color) {
    const hex = color.replace('#', '');
    const channels = [0, 2, 4].map(offset => Math.round(parseInt(hex.substring(offset, offset + 2), 16) * 0.99));

    return '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('');
}

if (typeof module !== 'undefined') {
    module.exports = {
        parseTrackPoints,
        fillMissingElevations,
        parseGpxTime,
        getTimingProblem,
        elapsedSeconds,
        frameAtSeconds,
        distanceInKm,
        segmentDistancesKm,
        cumulativeDistancesKm,
        arcLengthFractions,
        computeRouteLayout,
        computeElevationLayout,
        splFrames,
        buildSPL,
        generateSPL,
        generateElevationSPL,
        smoothedIntervals,
        findIdleSegments,
        removeSegments,
        computeCompressedFrames,
        formatDuration,
        generateSlightlyDifferentColor
    };
}
