import qrcode from 'qrcode-generator';

export function buildUpiPaymentUri(args: {
  vpa: string;
  payeeName: string;
  amountMinor: number;
  note?: string;
}): string | null {
  const pa = args.vpa.trim();
  if (!pa || !pa.includes('@')) return null;
  const pn = args.payeeName.trim() || 'Bistro';
  const am = (Math.max(0, args.amountMinor) / 100).toFixed(2);
  const params = new URLSearchParams({
    pa,
    pn,
    cu: 'INR',
  });
  if (args.amountMinor > 0) {
    params.set('am', am);
  }
  if (args.note?.trim()) {
    params.set('tn', args.note.trim());
  }
  return `upi://pay?${params.toString()}`;
}

export function renderQrSvgString(text: string, cellSize = 4): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize, margin: 2, scalable: true });
}
