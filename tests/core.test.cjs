// Unit tests for gpx-core.js. Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const core = require('../GPX 2 SVG and SPL/gpx-core.js');

// Minimal GPX reader for Node (the page uses DOMParser + parseTrackPoints)
function readSampleRide() {
    const gpx = readFileSync(resolve(__dirname, 'fixtures/sample-ride.gpx'), 'utf8');
    const points = [...gpx.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/trkpt>/g)].map(([, lat, lon, body]) => ({
        lat: parseFloat(lat),
        lon: parseFloat(lon),
        ele: /<ele>([^<]+)<\/ele>/.test(body) ? parseFloat(/<ele>([^<]+)<\/ele>/.exec(body)[1]) : NaN,
        time: core.parseGpxTime(/<time>([^<]+)<\/time>/.exec(body)[1])
    }));
    core.fillMissingElevations(points);
    return points;
}

const ride = readSampleRide();
const FPS = 60;
const STOP = { first: 420, last: 479 }; // the 60 s stop in the fixture
const GAP_INDEX = 700; // the 120 s recording gap ends at this point

const parseSPL = spl =>
    spl
        .split('\n')
        .slice(1)
        .map(row => row.split(' ').map(Number));

// Where DaVinci Resolve puts the dot for a displacement: the point at that
// fraction of the polyline's arc length
function pointAtFraction(xs, ys, fraction) {
    const lengths = [0];
    for (let i = 1; i < xs.length; i++) lengths.push(lengths[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]));
    const target = fraction * lengths[lengths.length - 1];
    let j = 1;
    while (j < lengths.length - 1 && lengths[j] < target) j++;
    const t = (target - lengths[j - 1]) / (lengths[j] - lengths[j - 1] || 1);
    return [xs[j - 1] + t * (xs[j] - xs[j - 1]), ys[j - 1] + t * (ys[j] - ys[j - 1])];
}

function maxDotError(layout, spl) {
    return Math.max(
        ...parseSPL(spl).map(([, fraction], i) => {
            const [x, y] = pointAtFraction(layout.x, layout.y, fraction);
            return Math.hypot(x - layout.x[i], y - layout.y[i]);
        })
    );
}

test('sample ride fixture is read completely', () => {
    assert.equal(ride.length, 950);
    assert.ok(ride.every(point => Number.isFinite(point.ele) && point.time instanceof Date));
    assert.equal(core.getTimingProblem(ride), '');
});

test('elevation dot stays on the drawn point of every timestamp', () => {
    const layout = core.computeElevationLayout(ride, 1920, 300);
    assert.ok(maxDotError(layout, core.generateElevationSPL(ride, FPS, 1920, 300)) < 1e-6);
});

test('route dot stays on the drawn point of every timestamp', () => {
    const layout = core.computeRouteLayout(ride);
    assert.ok(maxDotError(layout, core.generateSPL(ride, FPS)) < 1e-6);
});

test('elevation x axis is the travelled distance', () => {
    const layout = core.computeElevationLayout(ride, 1920, 300);
    const km = core.cumulativeDistancesKm(ride);
    layout.x.forEach((x, i) => assert.ok(Math.abs(x - (1920 * km[i]) / layout.totalDistanceKm) < 1e-9));
    assert.equal(layout.x[layout.x.length - 1], 1920);
});

test('route keeps true proportions (same px per km in every direction)', () => {
    const { x, y } = core.computeRouteLayout(ride);
    const ratios = [];
    for (let i = 1; i < ride.length; i++) {
        const km = core.distanceInKm(ride[i - 1].lat, ride[i - 1].lon, ride[i].lat, ride[i].lon);
        if (km > 0.005) ratios.push(Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]) / km);
    }
    assert.ok(Math.max(...ratios) / Math.min(...ratios) < 1.005);
});

test('route fits the 1920 x 1080 frame', () => {
    const { width, height, x, y } = core.computeRouteLayout(ride);
    assert.ok(width <= 1920 + 1e-9 && height <= 1080 + 1e-9);
    assert.ok(Math.abs(width - 1920) < 1e-9 || Math.abs(height - 1080) < 1e-9);
    assert.ok(x.every(v => v >= -1e-9 && v <= width + 1e-9) && y.every(v => v >= -1e-9 && v <= height + 1e-9));
});

test('SPL keys follow the timestamps and run from 0 to 1', () => {
    for (const spl of [core.generateSPL(ride, 29.97), core.generateElevationSPL(ride, 29.97, 1920, 300)]) {
        const keys = parseSPL(spl);
        const seconds = ride.map(point => core.elapsedSeconds(point.time, ride[0].time));
        assert.deepEqual(
            keys.map(([frame]) => frame),
            seconds.map(s => Math.round(s * 29.97))
        );
        assert.equal(keys[0][1], 0);
        assert.equal(keys[keys.length - 1][1], 1);
        assert.ok(keys.every(([, fraction], i) => i === 0 || fraction >= keys[i - 1][1]));
    }
});

test('pause removal drops the stop and shrinks the recording gap', () => {
    const fullDuration = core.elapsedSeconds(ride[ride.length - 1].time, ride[0].time);
    const { compressedFrames, newDuration } = core.computeCompressedFrames(ride, FPS, '2', '1', '60');

    // the stop (59 s between its first and last point) and 119 s of the gap are gone
    assert.equal(newDuration, fullDuration - 59 - 119);
    assert.equal(compressedFrames[compressedFrames.length - 1], newDuration * FPS);
    // all points of the stop share one frame, and the clock runs on 1 s later
    const stopFrames = new Set(compressedFrames.slice(STOP.first, STOP.last + 1));
    assert.equal(stopFrames.size, 1);
    assert.equal(compressedFrames[STOP.last + 1] - compressedFrames[STOP.last], FPS);
    assert.equal(compressedFrames[GAP_INDEX] - compressedFrames[GAP_INDEX - 1], FPS);
});

test('pause removal with thresholds that remove nothing keeps the timestamps', () => {
    const { compressedFrames, newDuration } = core.computeCompressedFrames(ride, FPS, '1000', '0', '0');
    assert.deepEqual(compressedFrames, core.splFrames(ride, FPS));
    assert.equal(newDuration, core.elapsedSeconds(ride[ride.length - 1].time, ride[0].time));
});

test('long recording gaps shrink to the surrounding intervals', () => {
    // 1 s logging with one 1.5 s and one 30 s gap, offset so the times carry rounding noise
    const times = [0, 1, 2, 3.5, 4.5, 34.5, 35.5].map(t => t + 0.1 + 0.2);
    const intervals = core.smoothedIntervals(times, 1);
    intervals.slice(1).forEach(interval => assert.ok(Math.abs(interval - 1) < 1e-9, String(interval)));
    // with no threshold nothing changes
    assert.deepEqual(
        core.smoothedIntervals(times, 0),
        times.map((t, i) => (i ? t - times[i - 1] : 0))
    );
});

test('missing elevations are filled from the nearest valid neighbour', () => {
    const points = [NaN, NaN, 5, NaN, 7, NaN].map(ele => ({ ele }));
    core.fillMissingElevations(points);
    assert.deepEqual(
        points.map(point => point.ele),
        [5, 5, 5, 5, 7, 7]
    );
    const none = [{ ele: NaN }, { ele: NaN }];
    core.fillMissingElevations(none);
    assert.deepEqual(
        none.map(point => point.ele),
        [0, 0]
    );
});

test('GPX timestamps are parsed strictly', () => {
    assert.equal(core.parseGpxTime('2025-01-01T10:00:00Z').toISOString(), '2025-01-01T10:00:00.000Z');
    assert.equal(core.parseGpxTime(' 2025-01-01T10:00:00.5+02:00 ').toISOString(), '2025-01-01T08:00:00.500Z');
    assert.equal(core.parseGpxTime('2025-01-01T10:00:00').toISOString(), '2025-01-01T10:00:00.000Z');
    for (const bad of ['2025-02-30T00:00:00Z', 'yesterday', '2025-01-01 10:00:00', '']) assert.equal(core.parseGpxTime(bad), null);
});

test('degenerate tracks give finite layouts', () => {
    const time = new Date(0);
    for (const points of [[{ lat: 50, lon: 14, ele: 100, time }], Array(3).fill({ lat: 50, lon: 14, ele: 100, time })]) {
        const route = core.computeRouteLayout(points);
        const elevation = core.computeElevationLayout(points, 1920, 300);
        const values = [route.width, route.height, ...route.x, ...route.y, ...elevation.x, ...elevation.y];
        assert.ok(values.every(Number.isFinite));
        assert.ok(core.arcLengthFractions(route.x, route.y).every(fraction => fraction === 0));
    }
});

test('durations and colours are formatted for the file names and the dots', () => {
    assert.equal(core.formatDuration(3723.5), '01-02-03-50');
    assert.equal(core.formatDuration(0), '00-00-00-00');
    assert.equal(core.generateSlightlyDifferentColor('#FFA500'), '#fca300');
    assert.equal(core.generateSlightlyDifferentColor('#000000'), '#000000');
});
