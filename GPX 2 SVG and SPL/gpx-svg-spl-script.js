// Converter page: builds the SVG graphics and wires the inputs and downloads.
// The GPX parsing, layouts and SPL generation live in gpx-core.js.

const SVG_NS = 'http://www.w3.org/2000/svg';
const GRID_LABEL_SPACE = 40; // extra height below the elevation graph for the km labels
const GRID_LINES = 5;
const GRID_COLOR = '#555555';

// --- SVG building ---

function svgElement(tag, attributes = {}, text = null) {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (text !== null) element.textContent = text;
    return element;
}

// The SVG root. The viewBox adds `margin` on every side so the dot and the
// shadow stay fully visible at the edges of the drawing.
function svgCanvas(width, height, margin) {
    return svgElement('svg', { width, height, viewBox: `-${margin} -${margin} ${width + 2 * margin} ${height + 2 * margin}` });
}

// Path data "M x,y x,y …" of the polyline, optionally offset (for the drop shadow)
function polylineData(xs, ys, offset = 0) {
    return `M ${xs.map((x, i) => `${x + offset},${ys[i] + offset} `).join('')}`;
}

function strokePath(id, color, width, d) {
    return svgElement('path', { stroke: color, 'stroke-width': width, 'stroke-linejoin': 'round', fill: 'none', id, d });
}

// The dot that Resolve moves along the path, drawn over a slightly larger outline
// dot. Resolve anchors it at the centre of the canvas.
const outlineRadius = radius => radius + radius * 0.2;

function dotMarkers(idPrefix, cx, cy, radius, mainColor, shadowColor) {
    return [
        svgElement('circle', { cx, cy, r: outlineRadius(radius), fill: generateSlightlyDifferentColor(shadowColor), id: `${idPrefix}OutlineDot` }),
        svgElement('circle', { cx, cy, r: radius, fill: generateSlightlyDifferentColor(mainColor), id: `${idPrefix}MainDot` })
    ];
}

// Route SVG. style: { mainColor, shadowColor, mainWidth, shadowWidth, shadowOffset, dotSize }
function generateRouteSVG(trackPoints, style) {
    const { width, height, x, y } = computeRouteLayout(trackPoints);
    const dotRadius = parseFloat(style.dotSize);
    const svg = svgCanvas(width, height, Math.max(10, dotRadius + style.shadowOffset + style.shadowWidth));

    svg.append(
        strokePath('ShadowPath', style.shadowColor, style.shadowWidth, polylineData(x, y, style.shadowOffset)),
        strokePath('MainPath', style.mainColor, style.mainWidth, polylineData(x, y)),
        ...dotMarkers('', width / 2, height / 2, dotRadius, style.mainColor, style.shadowColor)
    );
    return svg;
}

// Horizontal elevation lines with "m" labels and vertical distance lines with
// "km" labels (or % of the track when it has no distance)
function elevationGrid(layout, width, height, labelColor) {
    const elements = [];
    const label = (x, y, anchor, text) => svgElement('text', { x, y, 'text-anchor': anchor, 'font-size': '16', fill: labelColor }, text);
    const line = (x1, y1, x2, y2) => svgElement('line', { x1, y1, x2, y2, stroke: GRID_COLOR, 'stroke-width': 1 });

    for (let i = 0; i < GRID_LINES; i++) {
        const y = height - (i * height) / (GRID_LINES - 1);
        const elevation = layout.minEle + (layout.eleRange * i) / (GRID_LINES - 1);
        elements.push(line(0, y, width, y), label(-5, y + 4, 'end', Math.round(elevation) + ' m'));
    }
    for (let i = 0; i < GRID_LINES; i++) {
        const x = (i * width) / (GRID_LINES - 1);
        const text = layout.totalDistanceKm > 0 ? ((layout.totalDistanceKm * i) / (GRID_LINES - 1)).toFixed(1) + ' km' : Math.round((i * 100) / (GRID_LINES - 1)) + '%';
        elements.push(line(x, 0, x, height), label(x, height + 20, 'middle', text));
    }
    return elements;
}

// Elevation SVG. style as for the route; graph: { width, height, showGrid, fillColor }.
// With the grid, the profile is filled down to the baseline instead of shadowed.
function generateElevationSVG(trackPoints, style, graph) {
    const { width, height, showGrid } = graph;
    const layout = computeElevationLayout(trackPoints, width, height);
    const dotRadius = parseFloat(style.dotSize);
    const totalHeight = height + (showGrid ? GRID_LABEL_SPACE : 0);
    const svg = svgCanvas(width, totalHeight, Math.max(10, outlineRadius(dotRadius) + style.shadowOffset + style.shadowWidth));
    const mainData = polylineData(layout.x, layout.y);
    const mainPath = strokePath('ElevationMainPath', style.mainColor, style.mainWidth, mainData);

    if (showGrid) {
        const fill = svgElement('path', { d: `${mainData.trim()} L ${width},${height} L 0,${height} Z`, fill: graph.fillColor || style.mainColor });
        svg.append(...elevationGrid(layout, width, height, style.mainColor), fill, mainPath);
    } else {
        svg.append(strokePath('ElevationShadowPath', style.shadowColor, style.shadowWidth, polylineData(layout.x, layout.y, style.shadowOffset)), mainPath);
    }
    svg.append(...dotMarkers('Elevation', width / 2, totalHeight / 2, dotRadius, style.mainColor, style.shadowColor));
    return svg;
}

// --- Downloads ---

function downloadFile(content, type, filename) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    URL.revokeObjectURL(url);
    link.remove();
}

function downloadPreviewSVG(container, filename) {
    const svg = container.querySelector('svg');
    if (svg) downloadFile(new XMLSerializer().serializeToString(svg), 'image/svg+xml', filename);
}

// --- Page state and inputs ---

const byId = id => document.getElementById(id);
const fileInput = byId('fileInput');
const fileInputLabel = byId('fileInputLabel');
const frameRateInput = byId('frameRate');
const routeContainer = byId('svgContainer');
const elevationContainer = byId('elevationContainer');
const splDownloadButton = byId('splDownloadButton');
const altSplDownloadButton = byId('altSplDownloadButton');
const svgDownloadButton = byId('svgDownloadButton');
const altSvgDownloadButton = byId('altSvgDownloadButton');
const exportStatus = byId('exportStatus');
const settingsAndPreviews = [byId('labelInputTable'), routeContainer, elevationContainer];

let selectedPoints = [];
let timingProblem = '';

const intValue = id => parseInt(byId(id).value, 10);

function readRouteStyle() {
    return {
        mainColor: byId('mainColor').value,
        shadowColor: byId('shadowColor').value,
        mainWidth: intValue('mainWidth'),
        shadowWidth: intValue('shadowWidth'),
        shadowOffset: intValue('shadowOffset'),
        dotSize: intValue('dotSize')
    };
}

function readElevationStyle() {
    return {
        mainColor: byId('altMainColor').value,
        shadowColor: byId('altShadowColor').value,
        mainWidth: intValue('altMainWidth'),
        shadowWidth: intValue('altShadowWidth'),
        shadowOffset: intValue('altShadowOffset'),
        dotSize: intValue('dotSize')
    };
}

// Read once for both the preview and the SPL, so the SPL always matches the SVG
function readElevationGraph() {
    return {
        width: parseFloat(byId('altWidth').value),
        height: parseFloat(byId('altHeight').value),
        showGrid: byId('altShowGrid').checked,
        fillColor: byId('altFillColor').value
    };
}

function readFrameRate() {
    const rate = frameRateInput.valueAsNumber;
    return Number.isFinite(rate) && rate > 0 ? rate : null;
}

// Render both graphics from the selected file without reparsing on styling changes.
function renderPreviews() {
    if (!selectedPoints.length) return;
    routeContainer.replaceChildren(generateRouteSVG(selectedPoints, readRouteStyle()));
    elevationContainer.replaceChildren(generateElevationSVG(selectedPoints, readElevationStyle(), readElevationGraph()));
}

// Re-render at most once per 100 ms while the user drags or types
let renderTimer = null;
function renderPreviewsWithDelay() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderPreviews, 100);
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
    for (const button of [svgDownloadButton, altSvgDownloadButton, splDownloadButton, altSplDownloadButton]) button.hidden = !ready;
}

function exportSPL(elevation) {
    const frameRate = readFrameRate();
    if (!selectedPoints.length || timingProblem || frameRate === null) return;

    let duration = elapsedSeconds(selectedPoints[selectedPoints.length - 1].time, selectedPoints[0].time);
    let frames = null;
    if (byId('removePauses').checked) {
        const info = computeCompressedFrames(selectedPoints, frameRate, byId('pauseThreshold').value, byId('distanceThreshold').value, byId('timeGapThreshold').value);
        duration = info.newDuration;
        frames = info.compressedFrames;
    }
    // Prevent invalid SPL even if an unusually large rate overflows the numeric frame range.
    if (!Number.isSafeInteger(frameAtSeconds(duration, frameRate))) {
        exportStatus.textContent = 'That frame rate is too large for this recording. Enter a lower video frame rate.';
        return;
    }

    const durationLabel = formatDuration(duration);
    if (elevation) {
        const { width, height } = readElevationGraph();
        const content = generateElevationSPL(selectedPoints, frameRate, width, height, frames);
        downloadFile(content, 'text/plain', `SPL Elevation - Duration ${durationLabel} - GPS Animator Tool - Bikes with Ben.spl`);
    } else {
        downloadFile(generateSPL(selectedPoints, frameRate, frames), 'text/plain', `SPL - Duration ${durationLabel} - GPS Animator Tool - Bikes with Ben.spl`);
    }
}

function loadFile() {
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
}

// --- Wiring ---

const styleInputs = ['mainColor', 'shadowColor', 'mainWidth', 'shadowWidth', 'shadowOffset', 'altMainColor', 'altShadowColor', 'altMainWidth', 'altShadowWidth', 'altShadowOffset', 'altWidth', 'altHeight', 'altFillColor', 'dotSize'];
for (const id of styleInputs) byId(id).addEventListener('input', renderPreviewsWithDelay);
byId('altShowGrid').addEventListener('change', renderPreviewsWithDelay);

fileInput.addEventListener('change', loadFile);
frameRateInput.addEventListener('input', updateExportStatus);
splDownloadButton.addEventListener('click', () => exportSPL(false));
altSplDownloadButton.addEventListener('click', () => exportSPL(true));
svgDownloadButton.addEventListener('click', () => downloadPreviewSVG(routeContainer, 'SVG - GPS Animator Tool - Bikes with Ben.svg'));
altSvgDownloadButton.addEventListener('click', () => downloadPreviewSVG(elevationContainer, 'SVG - Elevation - GPS Animator Tool - Bikes with Ben.svg'));
