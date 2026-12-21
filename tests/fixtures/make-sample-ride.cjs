// Generates sample-ride.gpx: a deterministic synthetic ride for the tests.
// Run: node tests/fixtures/make-sample-ride.cjs
//
// 1 Hz recording at 50° N with every situation that is hard to keep in sync:
// changing speed, a steep slow climb, a stop, a fast descent, a recording gap
// and a few points without elevation.
const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

// [seconds, speed m/s, grade]
const SEGMENTS = [
    [120, 8, 0.0], // flat cruise
    [300, 2.0, 0.12], // slow steep climb
    [60, 0.0, 0.0], // stopped at the top (60 s)
    [90, 14, -0.1], // fast descent
    [200, 6, 0.03], // rolling
    [100, 3, 0.09], // another climb
    [80, 12, -0.08] // descent
];
const GAP_AFTER_POINT = 700; // the recorder pauses for 120 s after this point
const GAP_SECONDS = 120;
const MISSING_ELEVATION_EVERY = 97;

const START = Date.UTC(2025, 5, 1, 8, 0, 0);
let lat = 50.0;
let lon = 14.4;
let ele = 300;
let seconds = 0;
let heading = 0.3;
let index = 0;
const points = [];

for (const [duration, speed, grade] of SEGMENTS) {
    for (let s = 0; s < duration; s++) {
        heading += 0.02 * Math.sin(index / 37);
        lat += (speed * Math.cos(heading)) / 111320;
        lon += (speed * Math.sin(heading)) / (111320 * Math.cos((lat * Math.PI) / 180));
        ele += speed * grade + 0.3 * Math.sin(index / 5);
        seconds += index === GAP_AFTER_POINT ? GAP_SECONDS : 1;
        index++;
        const time = new Date(START + seconds * 1000).toISOString().replace('.000Z', 'Z');
        const eleTag = index % MISSING_ELEVATION_EVERY === 0 ? '' : `\n        <ele>${ele.toFixed(1)}</ele>`;
        points.push(`      <trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}">${eleTag}\n        <time>${time}</time>\n      </trkpt>`);
    }
}

const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="gps-overlay-toolkit tests" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>Sample ride</name>
    <trkseg>
${points.join('\n')}
    </trkseg>
  </trk>
</gpx>
`;
writeFileSync(resolve(__dirname, 'sample-ride.gpx'), gpx);
console.log(`Wrote ${points.length} points`);
