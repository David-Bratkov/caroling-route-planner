// A QR code as an SVG element. The library (vendor/) is loaded the first time one is shown.
const LIB = new URL('../vendor/qrcode-generator-1.4.4.js', import.meta.url).href;
let loading = null;

export async function qrCode(text, label) {
  loading ??= new Promise((ok, fail) => {
    const s = Object.assign(document.createElement('script'), { src: LIB, onload: ok, onerror: () => { loading = null; s.remove(); fail(new Error('offline')); } });
    document.head.append(s);
  });
  await loading;
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const box = document.createElement('div');
  box.innerHTML = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  const svg = box.querySelector('svg');
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  return svg;
}
