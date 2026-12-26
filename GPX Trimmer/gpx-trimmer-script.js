// GPX Trimmer: preview a GPX file on a map, cut points off its start and end,
// and download the trimmed file.

const fileInput = document.getElementById('fileInput');
const startTrim = document.getElementById('startTrim');
const endTrim = document.getElementById('endTrim');
const trimStatus = document.getElementById('trimStatus');
const downloadButton = document.getElementById('downloadButton');

let sourceDocument = null; // the parsed GPX as loaded
let hasPrefixedGPX = false;
let originalFileName = '';
let trimmedGPX = '';
let map = null;
let gpxLayer = null;

function trackPoints(doc) {
    // Match the GPX root's namespace (including null), never extension lookalikes.
    return doc.getElementsByTagNameNS(doc.documentElement.namespaceURI, 'trkpt');
}

// Keep the track points from startPercent to endPercent (of all <trkpt> elements,
// across every track segment). Return '' for an invalid or empty selection.
function trimGPX(gpxDocument, startPercent, endPercent) {
    if (!Number.isFinite(startPercent) || !Number.isFinite(endPercent)) return '';
    if (startPercent < 0 || endPercent > 100 || startPercent >= endPercent) return '';

    const count = trackPoints(gpxDocument).length;
    const startIndex = Math.floor(count * (startPercent / 100));
    const endIndex = Math.floor(count * (endPercent / 100));
    if (startIndex === endIndex) return ''; // Different percentages can round to the same point.

    const trimmed = gpxDocument.cloneNode(true);
    const points = Array.from(trackPoints(trimmed));

    points.forEach((point, i) => {
        if (i >= startIndex && i < endIndex) return;
        // Drop the indentation before the point too, so no blank lines are left behind
        const before = point.previousSibling;
        if (before && before.nodeType === Node.TEXT_NODE && !before.textContent.trim()) before.remove();
        point.remove();
    });

    return new XMLSerializer().serializeToString(trimmed);
}

// Leaflet-GPX 2.1.0 uses literal tag names. Unprefix GPX elements only in
// the map's copy, leaving the download and foreign extensions intact.
function leafletGPX(xml) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const elements = Array.from(doc.getElementsByTagNameNS(doc.documentElement.namespaceURI, '*'));
    for (const element of elements) {
        if (!element.prefix) continue;
        const plain = doc.createElement(element.localName);
        for (const attr of element.attributes) plain.setAttributeNodeNS(attr.cloneNode());
        while (element.firstChild) plain.appendChild(element.firstChild);
        element.replaceWith(plain);
    }
    return new XMLSerializer().serializeToString(doc);
}

// The map is created once; later updates only swap the track layer
function showOnMap(gpx) {
    if (gpxLayer) {
        map.removeLayer(gpxLayer);
        gpxLayer = null;
    }
    if (!gpx) return;
    if (!map) {
        map = L.map('map').setView([0, 0], 2);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(map);
    }
    const preview = hasPrefixedGPX ? leafletGPX(gpx) : gpx;
    gpxLayer = new L.GPX(preview, { async: true }).on('loaded', event => {
        if (event.target === gpxLayer) map.fitBounds(event.target.getBounds());
    }).addTo(map);
}

function updateTrim() {
    if (!sourceDocument) return;
    const start = startTrim.valueAsNumber;
    const end = endTrim.valueAsNumber;
    trimmedGPX = trimGPX(sourceDocument, start, end);
    downloadButton.disabled = !trimmedGPX;
    trimStatus.textContent = '';
    if (!trimmedGPX) {
        if (!trackPoints(sourceDocument).length) trimStatus.textContent = 'No track points found. Choose a GPX track.';
        else if (start >= end) trimStatus.textContent = 'Set Start Trim before End Trim.';
        else trimStatus.textContent = 'Widen the range to include at least one track point.';
    }
    showOnMap(trimmedGPX);
}

function downloadTrimmedGPX() {
    if (!trimmedGPX) return;
    const url = URL.createObjectURL(new Blob([trimmedGPX], { type: 'application/gpx+xml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = originalFileName.replace(/\.gpx$/i, '-trimmed.gpx');
    document.body.appendChild(link);
    link.click();
    URL.revokeObjectURL(url);
    link.remove();
}

fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    if (!file) return;
    if (!/\.gpx$/i.test(file.name)) {
        alert('Please upload a valid GPX file.');
        fileInput.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = () => {
        originalFileName = file.name;
        sourceDocument = new DOMParser().parseFromString(reader.result, 'text/xml');
        // Check once per file so extension prefixes alone cost nothing on slider updates.
        const elements = sourceDocument.getElementsByTagNameNS(sourceDocument.documentElement.namespaceURI, '*');
        hasPrefixedGPX = Array.prototype.some.call(elements, element => element.prefix);
        startTrim.value = 0;
        endTrim.value = 100;
        updateTrim();
        document.getElementById('trimControls').classList.remove('hidden');
        downloadButton.classList.remove('hidden');
    };
    reader.readAsText(file);
});

startTrim.addEventListener('input', updateTrim);
endTrim.addEventListener('input', updateTrim);
downloadButton.addEventListener('click', downloadTrimmedGPX);
