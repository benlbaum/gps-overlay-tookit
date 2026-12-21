// Function to convert degrees to radians
const radians = degrees => degrees * (Math.PI / 180);

// Parse GPX track points into a custom structure for easier access
function parseTrackPoints(gpxTrackPoints) {
    const points = Array.from(gpxTrackPoints).map(trkpt => {
        const lat = parseFloat(trkpt.getAttribute('lat'));
        const lon = parseFloat(trkpt.getAttribute('lon'));

        // Get time
        const timeNode = Array.from(trkpt.children).find(child => child.localName === 'time' && child.namespaceURI === trkpt.namespaceURI);
        const time = timeNode ? parseGpxTime(timeNode.textContent) : null;

        // Get elevation
        const eleNode = trkpt.getElementsByTagName('ele')[0];
        const ele = eleNode ? parseFloat(eleNode.textContent) : NaN;

        return {
            lat: lat,
            lon: lon,
            time: time,
            ele: ele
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

function elapsedSeconds(time, startTime) {
    return (time - startTime) / 1000;
}

function frameAtSeconds(seconds, frameRate) {
    return Math.round(seconds * frameRate);
}

// Compute haversine distances (in km) between points
function distanceInKm(lat1, lon1, lat2, lon2) {
    const earthRadius = 6371.0; // km
    const dlat = radians(lat2 - lat1);
    const dlon = radians(lon2 - lon1);
    const a = Math.sin(dlat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dlon / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return earthRadius * c;
}

// --- Shared geometry ---
//
// DaVinci Resolve (Fusion) moves the dot along the imported SVG path by a
// displacement in 0..1 that is measured along the path's *drawn* length. Each SPL
// key therefore has to hold the arc-length fraction of the drawn polyline at the
// vertex of that track point. To guarantee this, the SVG and the SPL of each
// graphic are built from the same layout function, and the SPL fraction is
// computed from the pixel lengths of exactly that polyline.

// Arc-length fraction (0..1) of the polyline at each vertex
function arcLengthFractions(xs, ys) {
    const cumulative = new Array(xs.length).fill(0);
    for (let i = 1; i < xs.length; i++) {
        cumulative[i] = cumulative[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
    }
    const total = cumulative[cumulative.length - 1] || 0;

    return cumulative.map(length => (total > 0 ? length / total : 0));
}

// Pixel layout of the route. Uses an equirectangular projection around the
// track's mid latitude, so east-west and north-south distances share one scale
// (raw degrees would stretch east-west segments by 1/cos(latitude)).
function computeRouteLayout(trackPoints) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;

    for (const point of trackPoints) {
        minLat = Math.min(minLat, point.lat);
        maxLat = Math.max(maxLat, point.lat);
        minLon = Math.min(minLon, point.lon);
        maxLon = Math.max(maxLon, point.lon);
    }

    const lonScale = Math.cos(radians((minLat + maxLat) / 2));
    const latRange = maxLat - minLat;
    const lonRange = (maxLon - minLon) * lonScale;
    const scale = Math.min(1920 / lonRange, 1080 / latRange);
    const width = lonRange && Number.isFinite(scale) ? lonRange * scale : 1;
    const height = latRange && Number.isFinite(scale) ? latRange * scale : 1;
    const x = trackPoints.map(point => (lonRange ? (point.lon - minLon) * lonScale * scale : width / 2));
    const y = trackPoints.map(point => (latRange ? height - (point.lat - minLat) * scale : height / 2));

    return { width, height, x, y };
}

// Pixel layout of the elevation profile: x is the travelled distance scaled to the
// graph width, y is the elevation scaled to the graph height.
function computeElevationLayout(trackPoints, svgWidth, svgHeight) {
    let minEle = Infinity;
    let maxEle = -Infinity;
    for (const point of trackPoints) {
        if (point.ele < minEle) minEle = point.ele;
        if (point.ele > maxEle) maxEle = point.ele;
    }
    if (minEle === Infinity || maxEle === -Infinity) {
        minEle = 0;
        maxEle = 0;
    }
    const eleRange = maxEle - minEle || 1;

    const cumulativeKm = new Array(trackPoints.length).fill(0);
    for (let i = 1; i < trackPoints.length; i++) {
        const prev = trackPoints[i - 1];
        const point = trackPoints[i];
        cumulativeKm[i] = cumulativeKm[i - 1] + distanceInKm(prev.lat, prev.lon, point.lat, point.lon);
    }
    const totalDistanceKm = cumulativeKm[cumulativeKm.length - 1] || 0;

    const x = cumulativeKm.map(km => (totalDistanceKm > 0 ? (svgWidth * km) / totalDistanceKm : 0));
    const y = trackPoints.map(point => svgHeight - (point.ele - minEle) * (svgHeight / eleRange));

    return { x, y, minEle, maxEle, eleRange, totalDistanceKm };
}

function splFrameIndex(trackPoints, index, frameRate, compressedFrames) {
    return compressedFrames
        ? compressedFrames[index]
        : frameAtSeconds(elapsedSeconds(trackPoints[index].time, trackPoints[0].time), frameRate);
}

// Build DFSP content: one key per track point, from its frame and path fraction
function buildSPL(trackPoints, frameRate, compressedFrames, fractions) {
    const splLines = ['DFSP'];
    for (let i = 0; i < trackPoints.length; i++) {
        splLines.push(`${splFrameIndex(trackPoints, i, frameRate, compressedFrames)} ${fractions[i]}`);
    }

    return splLines.join('\n');
}

// Generate SVG for the route path
function generateSVG(trackPoints, mainColor, shadowColor, mainWidth, shadowWidth, shadowOffset, dotSize = 10) {
    const layout = computeRouteLayout(trackPoints);
    const svgWidth = layout.width;
    const svgHeight = layout.height;

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');

    // Compute a dynamic margin to prevent the moving dot and shadow from being clipped.
    // The margin is based on the size of the main dot (radius 10), the shadow offset,
    // and the shadow stroke width. This ensures there is enough space around the
    // entire drawing so that the animated dot and shadow remain fully visible.
    const dotRadius = parseFloat(dotSize);
    const margin = Math.max(10, dotRadius + shadowOffset + shadowWidth);
    const viewBoxWidth = svgWidth + 2 * margin;
    const viewBoxHeight = svgHeight + 2 * margin;

    svg.setAttribute('width', svgWidth);
    svg.setAttribute('height', svgHeight);

    // Use a viewBox that includes the computed margin on all sides
    svg.setAttribute('viewBox', `-${margin} -${margin} ${viewBoxWidth} ${viewBoxHeight}`);

    const mainPath = document.createElementNS(svgNS, 'path');
    mainPath.setAttribute('stroke', mainColor);
    mainPath.setAttribute('stroke-width', mainWidth);
    mainPath.setAttribute('stroke-linejoin', 'round');
    mainPath.setAttribute('fill', 'none');
    mainPath.setAttribute('id', 'MainPath');

    const shadowPath = document.createElementNS(svgNS, 'path');
    shadowPath.setAttribute('stroke', shadowColor);
    shadowPath.setAttribute('stroke-width', shadowWidth);
    shadowPath.setAttribute('stroke-linejoin', 'round');
    shadowPath.setAttribute('fill', 'none');
    shadowPath.setAttribute('id', 'ShadowPath');

    const circle = document.createElementNS(svgNS, 'circle');
    circle.setAttribute('cx', svgWidth / 2);
    circle.setAttribute('cy', svgHeight / 2);
    circle.setAttribute('r', dotRadius);
    circle.setAttribute('fill', generateSlightlyDifferentColor(mainColor));
    circle.setAttribute('id', 'MainDot');

    const circleOutline = document.createElementNS(svgNS, 'circle');
    circleOutline.setAttribute('cx', svgWidth / 2);
    circleOutline.setAttribute('cy', svgHeight / 2);
    circleOutline.setAttribute('r', dotRadius + dotRadius * 0.2);
    circleOutline.setAttribute('fill', generateSlightlyDifferentColor(shadowColor));
    circleOutline.setAttribute('id', 'OutlineDot');

    let mainPathData = '';
    let shadowPathData = '';

    for (let i = 0; i < trackPoints.length; i++) {
        const x = layout.x[i];
        const y = layout.y[i];

        mainPathData += `${x},${y} `;
        shadowPathData += `${x + shadowOffset},${y + shadowOffset} `;
    }

    mainPath.setAttribute('d', `M ${mainPathData}`);
    shadowPath.setAttribute('d', `M ${shadowPathData}`);
    svg.appendChild(shadowPath);
    svg.appendChild(mainPath);
    svg.appendChild(circleOutline);
    svg.appendChild(circle);

    return svg;
}

// Generate SPL for the route path: each key is the arc-length fraction of the
// drawn route polyline at the track point's vertex.
function generateSPL(trackPoints, frameRate, compressedFrames = null) {
    const layout = computeRouteLayout(trackPoints);

    return buildSPL(trackPoints, frameRate, compressedFrames, arcLengthFractions(layout.x, layout.y));
}

// --- Elevation support functions ---

// Generate SVG for elevation profile
function generateElevationSVG(trackPoints, mainColor, shadowColor, mainWidth, shadowWidth, shadowOffset, svgWidth, svgHeight, showGrid = false, fillColor = null, dotSize = 10) {
    const layout = computeElevationLayout(trackPoints, svgWidth, svgHeight);
    const minEle = layout.minEle;
    const eleRange = layout.eleRange;
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');

    // Compute a dynamic margin for the elevation graph. We want to ensure that the
    // animated dot (and its outline) plus any shadow width/offset are fully visible.
    // The outline dot radius is 12, so use that as the base. Add the shadowOffset
    // and shadowWidth to provide additional space. Fall back to a minimum of 10.
    const dotRadius = parseFloat(dotSize);
    const dotOutlineRadius = dotRadius + dotRadius * 0.2;
    const margin = Math.max(10, dotOutlineRadius + shadowOffset + shadowWidth);

    // Reserve extra space at the bottom for x-axis labels when grid is enabled
    const extraSpacing = showGrid ? 40 : 0;
    const finalHeight = svgHeight + extraSpacing;
    const finalWidth = svgWidth;
    const viewBoxWidth = finalWidth + 2 * margin;
    const viewBoxHeight = finalHeight + 2 * margin;

    svg.setAttribute('width', finalWidth);
    // Set the total height so that labels fit inside the canvas (excluding margin)
    svg.setAttribute('height', finalHeight);
    // Use a viewBox that includes the computed margin on all sides
    svg.setAttribute('viewBox', `-${margin} -${margin} ${viewBoxWidth} ${viewBoxHeight}`);

    // Total distance in km for x-axis labels
    const totalDistanceKm = layout.totalDistanceKm;

    // Create main path and optionally shadow/fill
    const mainPath = document.createElementNS(svgNS, 'path');
    mainPath.setAttribute('stroke', mainColor);
    mainPath.setAttribute('stroke-width', mainWidth);
    mainPath.setAttribute('stroke-linejoin', 'round');
    mainPath.setAttribute('fill', 'none');
    mainPath.setAttribute('id', 'ElevationMainPath');

    const shadowPath = document.createElementNS(svgNS, 'path');
    shadowPath.setAttribute('stroke', shadowColor);
    shadowPath.setAttribute('stroke-width', shadowWidth);
    shadowPath.setAttribute('stroke-linejoin', 'round');
    shadowPath.setAttribute('fill', 'none');
    shadowPath.setAttribute('id', 'ElevationShadowPath');

    // Dot markers
    const circle = document.createElementNS(svgNS, 'circle');
    circle.setAttribute('cx', svgWidth / 2);

    // Center the dot vertically within the final SVG height to align with DaVinci resolve's anchor
    const centerY = (svgHeight + (showGrid ? 40 : 0)) / 2;
    circle.setAttribute('cy', centerY);
    circle.setAttribute('r', dotRadius);
    circle.setAttribute('fill', generateSlightlyDifferentColor(mainColor));
    circle.setAttribute('id', 'ElevationMainDot');

    const circleOutline = document.createElementNS(svgNS, 'circle');
    circleOutline.setAttribute('cx', svgWidth / 2);
    circleOutline.setAttribute('cy', centerY);
    circleOutline.setAttribute('r', dotRadius + dotRadius * 0.2);
    circleOutline.setAttribute('fill', generateSlightlyDifferentColor(shadowColor));
    circleOutline.setAttribute('id', 'ElevationOutlineDot');

    let mainPathData = '';
    let shadowPathData = '';

    for (let i = 0; i < trackPoints.length; i++) {
        const x = layout.x[i];
        const y = layout.y[i];

        mainPathData += `${x},${y} `;
        shadowPathData += `${x + shadowOffset},${y + shadowOffset} `;
    }

    mainPath.setAttribute('d', `M ${mainPathData}`);
    shadowPath.setAttribute('d', `M ${shadowPathData}`);

    // If grid and fill requested, build fill path and grid/labels

    if (showGrid) {
        // Build fill path closing to baseline
        const trimmed = mainPathData.trim();
        const fillPathData = `M ${trimmed} L ${svgWidth},${svgHeight} L 0,${svgHeight} Z`;
        const fillPath = document.createElementNS(svgNS, 'path');
        const color = fillColor || mainColor;

        fillPath.setAttribute('d', fillPathData);
        fillPath.setAttribute('fill', color);

        // Draw horizontal grid lines and labels
        const numYLines = 5;

        for (let i = 0; i < numYLines; i++) {
            const yVal = svgHeight - (i * svgHeight) / (numYLines - 1);
            const line = document.createElementNS(svgNS, 'line');

            line.setAttribute('x1', 0);
            line.setAttribute('y1', yVal);
            line.setAttribute('x2', svgWidth);
            line.setAttribute('y2', yVal);
            line.setAttribute('stroke', '#555555');
            line.setAttribute('stroke-width', 1);
            svg.appendChild(line);

            // Label for elevation
            const val = minEle + (eleRange * i) / (numYLines - 1);
            const text = document.createElementNS(svgNS, 'text');
            text.setAttribute('x', -5);
            text.setAttribute('y', yVal + 4);
            text.setAttribute('text-anchor', 'end');
            text.setAttribute('font-size', '16');
            text.setAttribute('fill', mainColor);
            text.textContent = Math.round(val) + ' m';
            svg.appendChild(text);
        }

        // Draw vertical grid lines and labels
        const numXLines = 5;

        for (let i = 0; i < numXLines; i++) {
            const xPos = (i * svgWidth) / (numXLines - 1);
            const vline = document.createElementNS(svgNS, 'line');
            vline.setAttribute('x1', xPos);
            vline.setAttribute('y1', 0);
            vline.setAttribute('x2', xPos);
            vline.setAttribute('y2', svgHeight);
            vline.setAttribute('stroke', '#555555');
            vline.setAttribute('stroke-width', 1);
            svg.appendChild(vline);

            // X-axis labels (distance in km if available)
            const text = document.createElementNS(svgNS, 'text');
            text.setAttribute('x', xPos);
            text.setAttribute('y', svgHeight + 20);
            text.setAttribute('text-anchor', 'middle');
            text.setAttribute('font-size', '16');
            text.setAttribute('fill', mainColor);
            let label;

            if (totalDistanceKm > 0) {
                const dist = ((totalDistanceKm * i) / (numXLines - 1)).toFixed(1);
                label = dist + ' km';
            } else {
                label = Math.round((i * 100) / (numXLines - 1)) + '%';
            }
            text.textContent = label;
            svg.appendChild(text);
        }

        // Append fill path before main path so it appears beneath
        svg.appendChild(fillPath);
        // Append main path for outline
        svg.appendChild(mainPath);
    } else {
        // Without grid, draw shadow path then main path
        svg.appendChild(shadowPath);
        svg.appendChild(mainPath);
    }
    // Append dots on top
    svg.appendChild(circleOutline);
    svg.appendChild(circle);

    return svg;
}

// Generate SPL for the elevation profile: each key is the arc-length fraction of
// the drawn elevation polyline at the track point's vertex. Steep sections are
// longer on screen, so the dot covers more of the curve there without any tuning
// constant. svgWidth and svgHeight must match the ones used for the SVG.
function generateElevationSPL(trackPoints, frameRate, svgWidth, svgHeight, compressedFrames = null) {
    const layout = computeElevationLayout(trackPoints, svgWidth, svgHeight);

    return buildSPL(trackPoints, frameRate, compressedFrames, arcLengthFractions(layout.x, layout.y));
}

// Compute compressed frame indices to remove idle (paused) segments from SPL.
// This function detects segments where there is negligible movement for a
// continuous duration exceeding a user‑defined threshold and removes the
// corresponding time. It returns an object containing the adjusted frame
// indices for each track point and the total new duration in seconds. The
// frame rate must be supplied by the caller via the frame rate input.
function computeCompressedFrames(trackPoints, frameRate, pauseThreshold, distanceThreshold, timeGapThreshold) {
    const len = trackPoints.length;

    if (len === 0) {
        return { compressedFrames: [], newDuration: 0 };
    }

    // Numeric conversions for thresholds
    const thresholdSec = parseFloat(pauseThreshold);
    const distThresholdMeters = parseFloat(distanceThreshold);
    const idleDistanceThreshold = isNaN(distThresholdMeters) ? 0.0 : distThresholdMeters / 1000; // convert m to km
    const gapThresholdSec = parseFloat(timeGapThreshold);
    // Build an array of original absolute times (seconds relative to start)
    const baseTime = trackPoints[0].time;
    const originalTimes = trackPoints.map(point => elapsedSeconds(point.time, baseTime));

    // Copy originalTimes into processedTimes for potential gap smoothing
    const processedTimes = originalTimes.slice();
    // Smooth large time gaps if a valid gap threshold is provided

    if (!isNaN(gapThresholdSec) && gapThresholdSec > 0) {
        for (let i = 1; i < len; i++) {
            const dt = processedTimes[i] - processedTimes[i - 1];

            if (dt > gapThresholdSec) {
                // Determine previous and next deltas
                let dtPrev;

                if (i >= 2) {
                    dtPrev = processedTimes[i - 1] - processedTimes[i - 2];
                } else {
                    dtPrev = dt;
                }

                let dtNext;
                if (i + 1 < len) {
                    // Use original times for next delta
                    dtNext = originalTimes[i + 1] - originalTimes[i];
                }

                // Compute new delta as average when both sides exist, otherwise use available
                let newDelta = dtPrev;
                if (dtNext !== undefined && !isNaN(dtNext) && dtNext > 0) {
                    newDelta = (dtPrev + dtNext) / 2;
                }

                // Reduction amount
                const reduction = dt - newDelta;

                if (reduction > 0) {
                    for (let j = i; j < len; j++) {
                        processedTimes[j] -= reduction;
                    }
                }
            }
        }
    }

    // Compute haversine distances (in km) between consecutive points
    const distances = new Array(len);
    distances[0] = 0;

    for (let i = 1; i < len; i++) {
        const prevLat = trackPoints[i - 1].lat;
        const prevLon = trackPoints[i - 1].lon;
        const currLat = trackPoints[i].lat;
        const currLon = trackPoints[i].lon;
        distances[i] = distanceInKm(prevLat, prevLon, currLat, currLon);
    }

    const removedSegments = [];
    let idleStartIndex = null;
    let idleAccumTime = 0;

    // Traverse points to identify idle segments based on distance and time thresholds
    for (let i = 1; i < len; i++) {
        const dt = processedTimes[i] - processedTimes[i - 1];

        if (distances[i] < idleDistanceThreshold) {
            if (idleStartIndex === null) {
                idleStartIndex = i; // index of the first idle point
            }
            idleAccumTime += dt;
        } else {
            // Movement resumed; if idle period long enough, mark removal
            if (idleStartIndex !== null) {
                if (idleAccumTime >= thresholdSec) {
                    const segStart = idleStartIndex;
                    const segEnd = i - 1; // last idle index
                    const duration = processedTimes[segEnd] - processedTimes[segStart];

                    if (duration > 0) {
                        removedSegments.push({ start: segStart, end: segEnd, duration: duration });
                    }
                }

                // Reset idle tracking
                idleStartIndex = null;
                idleAccumTime = 0;
            }
        }
    }

    // Handle idle segment at the end of the track
    if (idleStartIndex !== null && idleAccumTime >= thresholdSec) {
        const segStart = idleStartIndex;
        const segEnd = len - 1;
        const duration = processedTimes[segEnd] - processedTimes[segStart];

        if (duration > 0) {
            removedSegments.push({ start: segStart, end: segEnd, duration: duration });
        }
    }

    // Compute compressed times by subtracting removed durations from processedTimes
    const compressedTimes = new Array(len);
    let totalRemoved = 0;
    let segIdx = 0;
    let currentSeg = removedSegments.length > 0 ? removedSegments[0] : null;
    let segmentBaseTime = 0;

    for (let i = 0; i < len; i++) {
        // Advance to the next removal segment if we've passed the current one
        while (currentSeg && i > currentSeg.end && segIdx < removedSegments.length) {
            totalRemoved += currentSeg.duration;
            segIdx++;
            currentSeg = segIdx < removedSegments.length ? removedSegments[segIdx] : null;
            segmentBaseTime = 0;
        }

        if (currentSeg && i >= currentSeg.start && i <= currentSeg.end) {
            // Within an idle segment: all points get the same compressed time as the start of the segment
            if (i === currentSeg.start) {
                // compute base time for this segment relative to removed durations so far
                segmentBaseTime = processedTimes[currentSeg.start] - totalRemoved;
            }
            compressedTimes[i] = segmentBaseTime;
            // Do not update totalRemoved yet; we handle it when advancing past the segment
        } else {
            // Outside idle segments
            compressedTimes[i] = processedTimes[i] - totalRemoved;
        }
    }

    // Consume any remaining segments (update totalRemoved) – not strictly necessary but kept for completeness
    while (currentSeg && segIdx < removedSegments.length) {
        totalRemoved += currentSeg.duration;
        segIdx++;
        currentSeg = segIdx < removedSegments.length ? removedSegments[segIdx] : null;
    }

    // Calculate new duration after removing idle segments
    const newDuration = processedTimes[len - 1] - totalRemoved;
    // Convert times to frame indices
    const compressedFrames = compressedTimes.map(t => frameAtSeconds(t, frameRate));

    return { compressedFrames, newDuration };
}

// Download route SVG
function downloadSVG() {
    const svgContainer = document.getElementById('svgContainer');
    const svg = svgContainer.querySelector('svg');

    if (svg) {
        const svgData = new XMLSerializer().serializeToString(svg);
        const blob = new Blob([svgData], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'SVG - GPS Animator Tool - Bikes with Ben.svg';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        URL.revokeObjectURL(url);
        document.body.removeChild(a);
    }
}

// Download elevation SVG
function downloadElevationSVG() {
    const elevationContainer = document.getElementById('elevationContainer');
    const svg = elevationContainer.querySelector('svg');

    if (svg) {
        const svgData = new XMLSerializer().serializeToString(svg);
        const blob = new Blob([svgData], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'SVG - Elevation - GPS Animator Tool - Bikes with Ben.svg';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        URL.revokeObjectURL(url);
        document.body.removeChild(a);
    }
}

// Download route SPL
function downloadSPL(splContent, totalDuration) {
    const formattedDuration = formatDuration(totalDuration);
    const filename = `SPL - Duration ${formattedDuration} - GPS Animator Tool - Bikes with Ben.spl`;
    const blob = new Blob([splContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    URL.revokeObjectURL(url);
    document.body.removeChild(a);
}

// Download elevation SPL
function downloadElevationSPL(splContent, totalDuration) {
    const formattedDuration = formatDuration(totalDuration);
    const filename = `SPL Elevation - Duration ${formattedDuration} - GPS Animator Tool - Bikes with Ben.spl`;
    const blob = new Blob([splContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    URL.revokeObjectURL(url);
    document.body.removeChild(a);
}

// Format duration as HH-MM-SS-ss
function formatDuration(durationInSeconds) {
    const hours = Math.floor(durationInSeconds / 3600);
    const minutes = Math.floor((durationInSeconds % 3600) / 60);
    const seconds = Math.floor(durationInSeconds % 60);
    const milliseconds = Math.floor((durationInSeconds - Math.floor(durationInSeconds)) * 100);

    return `${padZero(hours)}-${padZero(minutes)}-${padZero(seconds)}-${padZero(milliseconds)}`;
}

function padZero(number) {
    return number.toString().padStart(2, '0');
}

// Generate slightly different color for dot backgrounds
function generateSlightlyDifferentColor(color) {
    const hexColor = color.replace('#', '');
    const r = parseInt(hexColor.substring(0, 2), 16);
    const g = parseInt(hexColor.substring(2, 4), 16);
    const b = parseInt(hexColor.substring(4, 6), 16);
    const colorDifferenceFactor = 0.99;
    const newR = Math.round(r * colorDifferenceFactor);
    const newG = Math.round(g * colorDifferenceFactor);
    const newB = Math.round(b * colorDifferenceFactor);
    const newHexColor = `#${newR.toString(16).padStart(2, '0')}${newG.toString(16).padStart(2, '0')}${newB.toString(16).padStart(2, '0')}`;

    return newHexColor;
}

// Render both graphics from the selected file without reparsing on styling changes.
function renderPreviews() {
    if (!selectedPoints.length) return;
    const svgContainer = document.getElementById('svgContainer');
    const elevationContainer = document.getElementById('elevationContainer');
    // Route parameters
    const mainColor = document.getElementById('mainColor').value;
    const shadowColor = document.getElementById('shadowColor').value;
    const mainWidth = parseInt(document.getElementById('mainWidth').value, 10);
    const shadowWidth = parseInt(document.getElementById('shadowWidth').value, 10);
    const shadowOffset = parseInt(document.getElementById('shadowOffset').value, 10);
    // Elevation parameters
    const altMainColor = document.getElementById('altMainColor').value;
    const altShadowColor = document.getElementById('altShadowColor').value;
    const altMainWidth = parseInt(document.getElementById('altMainWidth').value, 10);
    const altShadowWidth = parseInt(document.getElementById('altShadowWidth').value, 10);
    const altShadowOffset = parseInt(document.getElementById('altShadowOffset').value, 10);
    const altWidth = parseInt(document.getElementById('altWidth').value, 10);
    const altHeight = parseInt(document.getElementById('altHeight').value, 10);
    const altShowGrid = document.getElementById('altShowGrid').checked;
    const altFillColor = document.getElementById('altFillColor').value;

    const dotSize = parseInt(document.getElementById('dotSize').value, 10);

    const routeSvg = generateSVG(selectedPoints, mainColor, shadowColor, mainWidth, shadowWidth, shadowOffset, dotSize);
    const elevationSvg = generateElevationSVG(selectedPoints, altMainColor, altShadowColor, altMainWidth, altShadowWidth, altShadowOffset, altWidth, altHeight, altShowGrid, altFillColor, dotSize);
    svgContainer.replaceChildren(routeSvg);
    elevationContainer.replaceChildren(elevationSvg);
}

// Delay execution of renderPreviews to prevent rapid re-rendering
let timeoutId = null;
function renderPreviewsWithDelay() {
    if (timeoutId) {
        clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
        timeoutId = null;
        renderPreviews();
    }, 100);
}

// Hook route parameter inputs to renderPreviewsWithDelay
document.getElementById('mainColor').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('shadowColor').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('mainWidth').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('shadowWidth').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('shadowOffset').addEventListener('input', renderPreviewsWithDelay);

// Hook elevation parameter inputs to renderPreviewsWithDelay
document.getElementById('altMainColor').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altShadowColor').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altMainWidth').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altShadowWidth').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altShadowOffset').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altWidth').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altHeight').addEventListener('input', renderPreviewsWithDelay);
document.getElementById('altShowGrid').addEventListener('change', renderPreviewsWithDelay);
document.getElementById('altFillColor').addEventListener('input', renderPreviewsWithDelay);

// Hook general parameters to renderPreviewsWithDelay
document.getElementById('dotSize').addEventListener('input', renderPreviewsWithDelay);

const fileInput = document.getElementById('fileInput');
const fileInputLabel = document.getElementById('fileInputLabel');
const frameRateInput = document.getElementById('frameRate');
const splDownloadButton = document.getElementById('splDownloadButton');
const altSplDownloadButton = document.getElementById('altSplDownloadButton');
const svgDownloadButton = document.getElementById('svgDownloadButton');
const altSvgDownloadButton = document.getElementById('altSvgDownloadButton');
const exportStatus = document.getElementById('exportStatus');
const settingsAndPreviews = ['labelInputTable', 'svgContainer', 'elevationContainer'].map(id => document.getElementById(id));

let selectedPoints = [];
let timingProblem = '';

function readFrameRate() {
    const rate = frameRateInput.valueAsNumber;
    return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function updateExportStatus() {
    if (!selectedPoints.length) return;
    const invalidRate = readFrameRate() === null;
    const problem = timingProblem || (invalidRate ? 'Enter a video frame rate greater than 0, for example 29.97.' : '');
    splDownloadButton.disabled = altSplDownloadButton.disabled = Boolean(problem);
    frameRateInput.setAttribute('aria-invalid', String(invalidRate));
    exportStatus.textContent = problem;
}

function setFileReady(ready) {
    for (const element of settingsAndPreviews) element.classList.toggle('hidden', !ready);
    for (const button of [svgDownloadButton, altSvgDownloadButton, splDownloadButton, altSplDownloadButton]) {
        button.hidden = !ready;
    }
}

function exportSPL(elevation) {
    const frameRate = readFrameRate();
    if (!selectedPoints.length || timingProblem || frameRate === null) return;
    let duration = elapsedSeconds(selectedPoints[selectedPoints.length - 1].time, selectedPoints[0].time);
    let frames = null;
    if (document.getElementById('removePauses').checked) {
        const info = computeCompressedFrames(
            selectedPoints,
            frameRate,
            document.getElementById('pauseThreshold').value,
            document.getElementById('distanceThreshold').value,
            document.getElementById('timeGapThreshold').value
        );
        duration = info.newDuration;
        frames = info.compressedFrames;
    }
    // Prevent invalid SPL even if an unusually large rate overflows the numeric frame range.
    if (!Number.isSafeInteger(frameAtSeconds(duration, frameRate))) {
        exportStatus.textContent = 'That frame rate is too large for this recording. Enter a lower video frame rate.';
        return;
    }
    if (elevation) {
        const width = parseFloat(document.getElementById('altWidth').value);
        const height = parseFloat(document.getElementById('altHeight').value);
        downloadElevationSPL(generateElevationSPL(selectedPoints, frameRate, width, height, frames), duration);
    } else {
        downloadSPL(generateSPL(selectedPoints, frameRate, frames), duration);
    }
}

fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    selectedPoints = [];
    timingProblem = '';
    setFileReady(false);
    fileInputLabel.style.display = file ? 'none' : 'block';
    exportStatus.textContent = file ? 'Reading GPX…' : '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
        if (fileInput.files[0] !== file) return;
        const xml = new DOMParser().parseFromString(reader.result, 'text/xml');
        const tracks = xml.querySelectorAll('trkpt');
        const points = parseTrackPoints(tracks.length ? tracks : xml.querySelectorAll('rtept'));
        if (xml.querySelector('parsererror') || !points.length || points.some(point => !Number.isFinite(point.lat) || !Number.isFinite(point.lon))) {
            exportStatus.textContent = 'No readable GPX track or route points found. Choose another GPX file.';
            return;
        }
        selectedPoints = points;
        timingProblem = getTimingProblem(points);
        renderPreviews();
        updateExportStatus();
        setFileReady(true);
    };
    reader.onerror = () => {
        if (fileInput.files[0] === file) exportStatus.textContent = 'Could not read this GPX file. Choose it again or try a different file.';
    };
    reader.readAsText(file);
});

frameRateInput.addEventListener('input', updateExportStatus);
splDownloadButton.addEventListener('click', () => exportSPL(false));
altSplDownloadButton.addEventListener('click', () => exportSPL(true));
svgDownloadButton.addEventListener('click', downloadSVG);
altSvgDownloadButton.addEventListener('click', downloadElevationSVG);
