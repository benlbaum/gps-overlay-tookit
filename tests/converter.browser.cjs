// Browser test of both pages. Run: npm install && npx playwright install chromium && npm run test:browser
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

function gpx(
    times,
    kind = 'track',
    coords = [
        [40, -80],
        [40.001, -79.999],
        [40.001, -79.999],
        [40.001, -79.999],
        [40.002, -79.998]
    ]
) {
    const pointTag = kind === 'route' ? 'rtept' : 'trkpt';
    const points = times
        .map((time, i) => {
            const [lat, lon] = coords[i];
            const stamp = typeof time === 'number' ? new Date(Date.UTC(2025, 0, 1) + time * 1000).toISOString() : time;
            return `<${pointTag} lat="${lat}" lon="${lon}"><ele>${100 + i * 10}</ele>${stamp === null ? '' : `<time>${stamp}</time>`}</${pointTag}>`;
        })
        .join('');
    const geometry = kind === 'route' ? `<rte>${points}</rte>` : `<trk><trkseg>${points}</trkseg></trk>`;
    return `<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">${geometry}</gpx>`;
}

let downloadCount = 0;
async function download(page, id) {
    // Chromium throttles bursts of download requests; a human-paced pause keeps
    // this matrix from conflating browser behavior with converter behavior.
    if (downloadCount > 0 && downloadCount % 8 === 0) {
        await new Promise(resolve => setTimeout(resolve, 1100));
    }
    downloadCount++;
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator(id).click()]);
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
}

async function run() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    try {
        const page = await browser.newPage({ acceptDownloads: true });
        const errors = [];
        page.setDefaultTimeout(5000);
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href);
        await page.getByRole('link', { name: 'GPX to SVG/SPL Tool' }).click();
        const fileInput = page.locator('#fileInput');
        const status = page.locator('#exportStatus');
        const fps = page.locator('#frameRate');
        const routeSpl = '#splDownloadButton';
        const elevationSpl = '#altSplDownloadButton';
        const routeSvg = '#svgDownloadButton';
        const elevationSvg = '#altSvgDownloadButton';
        const upload = async (source, hasGeometry = true) => {
            await fileInput.setInputFiles({ name: 'test.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(source) });
            if (hasGeometry) {
                await page.locator(routeSvg).waitFor({ state: 'visible' });
                await page.locator(elevationSvg).waitFor({ state: 'visible' });
            } else {
                await page.getByText(/No readable GPX/).waitFor();
                assert.equal(await page.locator(routeSvg).isVisible(), false);
            }
        };
        await upload(gpx([0, 10, 20, 50, 1000]));
        assert.equal(await status.textContent(), '');
        await page.locator('#timeGapThreshold').fill('0');
        for (const rate of [29.97, 23.976, 30]) {
            await fps.fill(String(rate));
            assert.equal(await fps.evaluate(input => input.checkValidity()), true);
            for (const compress of [false, true]) {
                await page.locator('#removePauses').setChecked(compress);
                for (const button of [routeSpl, elevationSpl]) {
                    const { name, text } = await download(page, button);
                    const [header, ...rows] = text.split('\n');
                    assert.equal(header, 'DFSP');
                    const values = rows.map(row => row.split(' ').map(Number));
                    assert.ok(values.every(([frame, fraction]) => Number.isInteger(frame) && Number.isFinite(fraction)));
                    const seconds = compress ? [0, 10, 20, 20, 970] : [0, 10, 20, 50, 1000];
                    assert.deepEqual(
                        values.map(([frame]) => frame),
                        seconds.map(sec => Math.round(sec * rate))
                    );
                    assert.match(name, compress ? /00-16-10-00/ : /00-16-40-00/);
                }
            }
        }
        await fps.fill('');
        assert.match(await status.textContent(), /greater than 0/);
        assert.equal(await page.locator(routeSpl).isDisabled(), true);
        assert.equal(await page.locator(elevationSpl).isDisabled(), true);
        await fps.fill('-1');
        assert.equal(await page.locator(routeSpl).isDisabled(), true);
        await fps.fill('29.97');
        assert.equal(await page.locator(routeSpl).isEnabled(), true);

        const cases = [
            [
                gpx([null, null], 'route', [
                    [40, -80],
                    [40, -79.999]
                ]),
                /valid timestamp/
            ],
            [gpx([null, null, null]), /valid timestamp/],
            [gpx([0, null, 3]), /valid timestamp/],
            [gpx([0, 'invalid', 3]), /valid timestamp/],
            [gpx([0, '2025-02-30T00:00:02Z', 3]), /valid timestamp/],
            [gpx([0, 3, 2]), /chronological order/],
            [gpx([0, 0]), /two different timestamps/]
        ];
        for (const [source, message] of cases) {
            await upload(source);
            assert.match(await status.textContent(), message);
            for (const button of [routeSpl, elevationSpl]) assert.equal(await page.locator(button).isDisabled(), true);
            for (const button of [routeSvg, elevationSvg]) {
                const { text } = await download(page, button);
                assert.match(text, /<svg/);
                assert.doesNotMatch(text, /NaN|Infinity/);
            }
        }
        await upload('<gpx><trk>', false);
        await upload(gpx(['2024-12-31T19:00:00-05:00', 0, 3]));
        assert.equal(await status.textContent(), '');
        assert.equal(await page.locator(routeSpl).isEnabled(), true);
        await page.locator('#removePauses').setChecked(false);
        const recovered = await download(page, routeSpl);
        assert.deepEqual(
            recovered.text
                .split('\n')
                .slice(1)
                .map(row => Number(row.split(' ')[0])),
            [0, 0, 90]
        );

        // Dot sync: Resolve moves the dot by arc length along the drawn path, so every
        // SPL fraction must equal the arc-length fraction of its vertex in the SVG path.
        // Uneven speed (and an east-west leg) breaks any distance- or index-based mapping.
        const steps = [
            [0.0001, 0],
            [0.0001, 0],
            [0.002, 0],
            [0, 0.003],
            [0.0002, 0.0001],
            [0.0015, -0.002],
            [0.00005, 0],
            [0.001, 0.001]
        ];
        const syncCoords = steps.reduce((acc, [dlat, dlon]) => [...acc, [acc[acc.length - 1][0] + dlat, acc[acc.length - 1][1] + dlon]], [[50, 14]]);
        const assertDotSync = async label => {
            for (const [svgButton, splButton, pathId] of [
                [elevationSvg, elevationSpl, 'ElevationMainPath'],
                [routeSvg, routeSpl, 'MainPath']
            ]) {
                const svgText = (await download(page, svgButton)).text;
                const pathTag = new RegExp(`<path[^>]*id="${pathId}"[^>]*>`).exec(svgText)[0];
                const vertices = / d="M ([^"]*)"/
                    .exec(pathTag)[1]
                    .trim()
                    .split(/\s+/)
                    .map(pair => pair.split(',').map(Number));
                const lengths = [0];
                for (let i = 1; i < vertices.length; i++) lengths.push(lengths[i - 1] + Math.hypot(vertices[i][0] - vertices[i - 1][0], vertices[i][1] - vertices[i - 1][1]));
                const fractions = (await download(page, splButton)).text
                    .split('\n')
                    .slice(1)
                    .map(row => Number(row.split(' ')[1]));
                assert.equal(fractions.length, vertices.length);
                fractions.forEach((fraction, i) => assert.ok(Math.abs(fraction - lengths[i] / lengths[lengths.length - 1]) < 1e-9, `${label}: ${pathId} key ${i}`));
            }
        };
        await upload(
            gpx(
                syncCoords.map((_, i) => i * 5),
                'track',
                syncCoords
            )
        );
        await assertDotSync('uneven steps');

        // The sample ride (1 Hz, stop, steep climb, fast descent, gap, missing elevations),
        // also with the grid on and a fractional graph size: the preview and the SPL
        // must use the same size.
        const sampleRide = await readFile(resolve(__dirname, 'fixtures/sample-ride.gpx'));
        await fileInput.setInputFiles({ name: 'sample-ride.gpx', mimeType: 'application/gpx+xml', buffer: sampleRide });
        await page.locator(routeSvg).waitFor({ state: 'visible' });
        await page.locator('#removePauses').setChecked(true);
        await assertDotSync('sample ride');
        await page.locator('#altShowGrid').setChecked(true);
        await page.locator('#altWidth').fill('1000.5');
        await page.waitForTimeout(250); // preview re-render is debounced
        await assertDotSync('sample ride, grid, fractional width');
        const gridSvg = (await download(page, elevationSvg)).text;
        assert.match(gridSvg, /<path d="M [\d.]+,[\d.]+ /); // fill path starts with one "M"
        assert.match(gridSvg, />\d+\.\d km</);

        // GPX Trimmer, with Leaflet replaced by a stub so the test needs no network
        await page.route(/leaflet\.js|gpx\.min\.js/, route =>
            route.fulfill({
                contentType: 'text/javascript',
                body: `window.mapsCreated = 0;
                    const layer = { on() { return layer; }, addTo() { return layer; }, getBounds() {} };
                    window.L = {
                        map() { window.mapsCreated++; const map = { setView: () => map, removeLayer() { window.preview = null; }, fitBounds() {} }; return map; },
                        tileLayer: () => ({ addTo() {} }),
                        GPX: function (xml) { window.preview = xml; return layer; }
                    };`
            })
        );
        await page.route(/unpkg\.com|tile\.openstreetmap/, route => route.abort());
        await page.goto(pathToFileURL(resolve(__dirname, '../GPX Trimmer/gpx-trimmer.html')).href);
        await page.locator('#fileInput').setInputFiles({ name: 'sample-ride.GPX', mimeType: 'application/gpx+xml', buffer: sampleRide });
        await page.locator('#downloadButton').waitFor({ state: 'visible' });
        await page.locator('#startTrim').fill('10');
        await page.locator('#endTrim').fill('50');
        const trimmed = await download(page, '#downloadButton');
        const allPoints = sampleRide.toString().match(/<trkpt [^>]*>/g);
        const keptPoints = trimmed.text.match(/<trkpt [^>]*>/g);
        assert.equal(trimmed.name, 'sample-ride-trimmed.gpx');
        assert.deepEqual(keptPoints, allPoints.slice(95, 475));
        assert.doesNotMatch(trimmed.text, /\n\s*\n/);

        const trimButton = page.locator('#downloadButton');
        const trimStatus = page.locator('#trimStatus');
        const expectBlocked = async () => {
            assert.equal(await trimButton.isDisabled(), true);
            assert.equal(await trimStatus.isVisible(), true);
            assert.match(await trimStatus.textContent(), /\S/);
            assert.equal(await page.evaluate(() => window.preview), null);
        };
        await page.locator('#startTrim').fill('75'); // crossed
        await expectBlocked();
        await page.locator('#endTrim').fill('75'); // equal
        await expectBlocked();
        await page.locator('#endTrim').fill('100');
        assert.equal(await trimStatus.textContent(), '');
        const restored = await download(page, '#downloadButton');
        assert.deepEqual(restored.text.match(/<trkpt [^>]*>/g), allPoints.slice(712));
        assert.equal(await page.evaluate(() => window.preview), restored.text);

        const uploadTrack = times => fileInput.setInputFiles({ name: 'short.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx(times)) });
        await uploadTrack([]);
        await trimStatus.filter({ hasText: /no track points/i }).waitFor();
        await expectBlocked();
        await uploadTrack([0, 1, 2, 3]);
        await page.locator('#downloadButton:enabled').waitFor();
        await page.locator('#endTrim').fill('1'); // 0–1% of four points rounds to [0, 0)
        await expectBlocked();
        await page.locator('#endTrim').fill('25');
        const single = await download(page, '#downloadButton');
        assert.equal(single.text.match(/<trkpt /g).length, 1);
        assert.match(single.text, /<ele>100<\/ele>/);

        // The same selection spans two segments with or without a GPX prefix.
        const ns = 'http://www.topografix.com/GPX/1/1';
        for (const [prefix, declaration] of [['p:', `xmlns:p="${ns}"`], ['', `xmlns="${ns}"`], ['', '']]) {
            const point = i => `<${prefix}trkpt lat="40.${i}" lon="-80"><${prefix}ele>${100 + i}</${prefix}ele>
                <${prefix}time>2025-01-01T00:00:0${i}Z</${prefix}time></${prefix}trkpt>`;
            const xml = `<${prefix}gpx ${declaration} xmlns:x="urn:test" version="1.1" creator="test">
                <${prefix}metadata><${prefix}name>A &amp; B</${prefix}name>
                    <${prefix}extensions><x:trkpt>keep</x:trkpt></${prefix}extensions>
                </${prefix}metadata>
                <${prefix}trk>
                    <${prefix}trkseg>${point(0)}${point(1)}</${prefix}trkseg>
                    <${prefix}trkseg>${point(2)}${point(3)}</${prefix}trkseg>
                </${prefix}trk>
            </${prefix}gpx>`;
            await fileInput.setInputFiles({ name: 'segments.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(xml) });
            await page.waitForFunction(() => document.getElementById('endTrim').value === '100');
            assert.equal(await trimStatus.textContent(), '');
            await page.locator('#startTrim').fill('25');
            await page.locator('#endTrim').fill('25');
            await expectBlocked();
            assert.match(await trimStatus.textContent(), /before End Trim/);
            await page.locator('#endTrim').fill('75');
            const { text } = await download(page, '#downloadButton');
            const result = await page.evaluate(text => {
                const doc = new DOMParser().parseFromString(text, 'text/xml');
                const uri = doc.documentElement.namespaceURI;
                const tags = (node, name) => Array.from(node.getElementsByTagNameNS(uri, name));
                const pointData = (pt, find) => [pt.getAttribute('lat'), find(pt, 'ele')[0].textContent, find(pt, 'time')[0].textContent];
                // Leaflet-GPX 2.1.0 looks up literal tag names in the preview XML.
                const preview = new DOMParser().parseFromString(window.preview, 'text/xml');
                const literal = (node, name) => Array.from(node.getElementsByTagName(name));
                const track = literal(preview, 'trk')[0];
                return {
                    uri,
                    prefix: doc.documentElement.prefix,
                    name: tags(tags(doc, 'metadata')[0], 'name')[0].textContent,
                    extension: doc.getElementsByTagNameNS('urn:test', 'trkpt')[0].textContent,
                    segments: tags(doc, 'trkseg').map(seg => tags(seg, 'trkpt').map(pt => pointData(pt, tags))),
                    preview: literal(track, 'trkseg').map(seg => literal(seg, 'trkpt').map(pt => pointData(pt, literal)))
                };
            }, text);
            assert.equal(result.uri, declaration ? ns : null);
            assert.equal(result.prefix, prefix ? 'p' : null);
            assert.equal(result.name, 'A & B');
            assert.equal(result.extension, 'keep');
            assert.deepEqual(result.segments, [[['40.1', '101', '2025-01-01T00:00:01Z']], [['40.2', '102', '2025-01-01T00:00:02Z']]]);
            assert.deepEqual(result.preview, result.segments);
        }
        assert.equal(await page.evaluate(() => window.mapsCreated), 1);

        assert.deepEqual(errors, []);
        console.log('PASS: root navigation; 12 timing exports; decimal input; GPX timestamp errors and SVG downloads; malformed file and recovery; dot sync incl. sample ride; trimmer.');
    } finally {
        await browser.close();
    }
}
run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
