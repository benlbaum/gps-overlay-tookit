// GPX Trimmer: preview a GPX file on a map, cut points off its start and end,
// and download the trimmed file.

const fileInput = document.getElementById('fileInput');
const startTrim = document.getElementById('startTrim');
const endTrim = document.getElementById('endTrim');
const downloadButton = document.getElementById('downloadButton');

let sourceDocument = null; // the parsed GPX as loaded
let originalFileName = '';
let trimmedGPX = '';
let map = null;
let gpxLayer = null;

// Keep the track points from startPercent to endPercent (of all <trkpt> elements,
// across every track segment) and return the serialized GPX
function trimGPX(gpxDocument, startPercent, endPercent) {
    const trimmed = gpxDocument.cloneNode(true);
    const points = Array.from(trimmed.getElementsByTagName('trkpt'));
    const startIndex = Math.floor(points.length * (startPercent / 100));
    const endIndex = Math.floor(points.length * (endPercent / 100));

    points.forEach((point, i) => {
        if (i >= startIndex && i < endIndex) return;
        // Drop the indentation before the point too, so no blank lines are left behind
        const before = point.previousSibling;
        if (before && before.nodeType === Node.TEXT_NODE && !before.textContent.trim()) before.remove();
        point.remove();
    });

    return new XMLSerializer().serializeToString(trimmed);
}

// The map is created once; later updates only swap the track layer
function showOnMap(gpx) {
    if (!map) {
        map = L.map('map').setView([0, 0], 2);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(map);
    }
    if (gpxLayer) map.removeLayer(gpxLayer);
    gpxLayer = new L.GPX(gpx, { async: true }).on('loaded', event => map.fitBounds(event.target.getBounds())).addTo(map);
}

function updateTrim() {
    if (!sourceDocument) return;
    trimmedGPX = trimGPX(sourceDocument, parseInt(startTrim.value, 10), parseInt(endTrim.value, 10));
    showOnMap(trimmedGPX);
}

function downloadTrimmedGPX() {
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
