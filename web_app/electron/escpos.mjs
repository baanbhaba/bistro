import net from 'node:net';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/**
 * Normalizes strings to printer-safe ASCII (converts INR sign cleanly).
 */
export function toPrinterAscii(text) {
  return String(text ?? '')
    .replaceAll('₹', 'Rs.')
    .replaceAll('·', '|')
    .replaceAll('×', 'x')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function wrapText(text, maxWidth) {
  const clean = toPrinterAscii(text).trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      if (w.length <= maxWidth) {
        cur = w;
      } else {
        for (let i = 0; i < w.length; i += maxWidth) {
          lines.push(w.slice(i, i + maxWidth));
        }
      }
    } else if (cur.length + 1 + w.length <= maxWidth) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      if (w.length <= maxWidth) {
        cur = w;
      } else {
        for (let i = 0; i < w.length; i += maxWidth) {
          const chunk = w.slice(i, i + maxWidth);
          if (chunk.length === maxWidth && i + maxWidth < w.length) {
            lines.push(chunk);
          } else {
            cur = chunk;
          }
        }
        if (cur === w) cur = '';
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

class EscPosBuilder {
  constructor() {
    this.chunks = [];
  }

  raw(bytes) {
    this.chunks.push(Buffer.from(bytes));
    return this;
  }

  init() {
    return this.raw([ESC, 0x40]);
  }

  align(mode) {
    const val = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    return this.raw([ESC, 0x61, val]);
  }

  bold(on) {
    return this.raw([ESC, 0x45, on ? 1 : 0]);
  }

  invert(on) {
    return this.raw([GS, 0x42, on ? 1 : 0]);
  }

  size(doubleWidth, doubleHeight) {
    const n = (doubleWidth ? 0x10 : 0) | (doubleHeight ? 0x01 : 0);
    return this.raw([GS, 0x21, n]);
  }

  textLine(str = '') {
    const ascii = toPrinterAscii(str);
    this.chunks.push(Buffer.from(ascii, 'ascii'));
    this.chunks.push(Buffer.from([LF]));
    return this;
  }

  rule(cols, ch = '-') {
    return this.textLine(ch.repeat(cols));
  }

  twoCol(left, right, cols) {
    const rStr = toPrinterAscii(right).trim();
    const lMax = Math.max(8, cols - rStr.length - 1);
    const wrapped = wrapText(left, lMax);
    if (wrapped.length === 0) {
      return this.textLine(rStr.padStart(cols));
    }
    const first = wrapped[0];
    const gap = Math.max(1, cols - first.length - rStr.length);
    this.textLine(`${first}${' '.repeat(gap)}${rStr}`);
    for (let i = 1; i < wrapped.length; i++) {
      this.textLine(`  ${wrapped[i]}`);
    }
    return this;
  }

  qrCode(data) {
    const payload = Buffer.from(toPrinterAscii(data), 'ascii');
    if (payload.length === 0) return this;
    const storeLen = payload.length + 3;
    const pL = storeLen & 0xff;
    const pH = (storeLen >> 8) & 0xff;
    // Model 2, dot size 5, ECC M (49)
    this.raw([GS, 0x28, 0x6b, 4, 0, 49, 65, 50, 0]);
    this.raw([GS, 0x28, 0x6b, 3, 0, 49, 67, 5]);
    this.raw([GS, 0x28, 0x6b, 3, 0, 49, 69, 49]);
    this.raw([GS, 0x28, 0x6b, pL, pH, 49, 80, 48]);
    this.chunks.push(payload);
    this.raw([GS, 0x28, 0x6b, 3, 0, 49, 81, 48]);
    this.raw([LF]);
    return this;
  }

  feed(lines = 3) {
    return this.raw([ESC, 0x64, Math.max(0, Math.min(20, lines))]);
  }

  cut() {
    return this.raw([GS, 0x56, 0x42, 0x03]);
  }

  toBuffer() {
    return Buffer.concat(this.chunks);
  }
}

/**
 * Builds ESC/POS receipt or no-price prep slip bytes for 58mm (32 col) or 80mm (48 col).
 */
export function buildEscPosSlipBytes(input) {
  const cols = input.paperWidthMm === 58 ? 32 : 48;
  const hidePrices = Boolean(input.hidePrices);
  const b = new EscPosBuilder();
  b.init();

  if (input.restaurantName && !hidePrices) {
    b.align('center').bold(true);
    for (const ln of wrapText(input.restaurantName.toUpperCase(), cols)) {
      b.textLine(ln);
    }
    b.bold(false);
  }
  if (input.restaurantAddress && !hidePrices) {
    for (const ln of wrapText(input.restaurantAddress, cols)) {
      b.textLine(ln);
    }
  }
  if (input.restaurantPhone && !hidePrices) {
    b.textLine(`Tel: ${input.restaurantPhone}`);
  }

  b.align('center');
  if (hidePrices) {
    b.bold(true).textLine('PREP / KOT SLIP').bold(false);
  }
  b.bold(true).size(true, true).textLine(`ORDER #${input.slipCode}`).size(false, false);

  const bannerRaw = toPrinterAscii(input.orderTypeBanner || 'PARCEL').trim();
  const paddedBanner =
    bannerRaw.length >= cols
      ? bannerRaw.slice(0, cols)
      : `${' '.repeat(Math.floor((cols - bannerRaw.length) / 2))}${bannerRaw}${' '.repeat(Math.ceil((cols - bannerRaw.length) / 2))}`;
  b.invert(true).textLine(paddedBanner).invert(false).bold(false);

  if (input.timestampText) {
    b.textLine(input.timestampText);
  }

  b.align('left');
  if (input.guestText) {
    for (const ln of wrapText(`Guest: ${input.guestText}`, cols)) b.textLine(ln);
  }
  if (input.billNotes) {
    b.bold(true);
    for (const ln of wrapText(`Note: ${input.billNotes}`, cols)) b.textLine(ln);
    b.bold(false);
  }

  b.rule(cols, '-');
  if (hidePrices) {
    b.bold(true).textLine('QTY  ITEM').bold(false);
  } else {
    b.bold(true).twoCol('ITEM', 'AMOUNT', cols).bold(false);
  }
  b.rule(cols, '-');

  for (const item of input.items ?? []) {
    if (hidePrices) {
      b.bold(true);
      for (const ln of wrapText(`${item.qty}x ${item.name}`, cols)) {
        b.textLine(ln);
      }
      b.bold(false);
    } else {
      b.twoCol(`${item.qty} x ${item.name}`, item.amountText ?? '', cols);
    }
    for (const ex of item.extras ?? []) {
      for (const ln of wrapText(`  + ${ex}`, cols)) b.textLine(ln);
    }
    if (item.notes) {
      for (const ln of wrapText(`  Note: ${item.notes}`, cols)) b.textLine(ln);
    }
  }

  if (!hidePrices) {
    b.rule(cols, '=');
    if (input.subtotalText) {
      b.twoCol('Subtotal', input.subtotalText, cols);
    }
    if (input.discountText) {
      b.twoCol(input.discountLabel || 'Discount', `-${input.discountText}`, cols);
    }
    if (input.extraChargeText) {
      b.twoCol(input.extraChargeLabel || 'Charge', input.extraChargeText, cols);
    }
    b.bold(true).size(false, true);
    b.twoCol('TOTAL', input.totalText ?? '', cols);
    b.size(false, false).bold(false);
    b.rule(cols, '-');

    if (input.payments && input.payments.length > 0) {
      for (const p of input.payments) {
        b.twoCol(p.label, p.amountText, cols);
      }
    } else {
      b.twoCol('Payment', input.statusLabel || 'Unpaid', cols);
    }

    if (input.upiUri) {
      b.align('center').rule(cols, '-');
      b.bold(true).textLine(`Scan UPI: ${input.remainingText ?? ''}`).bold(false);
      b.qrCode(input.upiUri);
    }

    if (input.footerText) {
      b.align('center').rule(cols, '-');
      for (const ln of wrapText(input.footerText, cols)) b.textLine(ln);
    }
  }

  b.feed(3);
  if (input.autoCut !== false) {
    b.cut();
  }
  return b.toBuffer();
}

export function buildEscPosTestBytes({
  paperWidthMm = 80,
  restaurantName = 'Bistro POS',
  autoCut = true,
} = {}) {
  const cols = paperWidthMm === 58 ? 32 : 48;
  const b = new EscPosBuilder();
  b.init();
  b.align('center').bold(true).size(true, true);
  b.textLine(restaurantName || 'BISTRO POS');
  b.size(false, false);
  b.invert(true);
  const label = `TEST PRINT (${paperWidthMm}MM)`;
  const padL = Math.max(0, Math.floor((cols - label.length) / 2));
  const padR = Math.max(0, cols - label.length - padL);
  b.textLine(`${' '.repeat(padL)}${label}${' '.repeat(padR)}`);
  b.invert(false).bold(false);
  b.align('left').rule(cols, '-');
  b.twoCol('Line width check', `${cols} cols`, cols);
  b.twoCol('2 x Paneer Tikka', 'Rs. 500.00', cols);
  b.rule(cols, '=');
  b.align('center').textLine('Printer connection OK!');
  b.feed(3);
  if (autoCut) b.cut();
  return b.toBuffer();
}

export function sendEscPosTcp({ host, port = 9100, bytes, timeoutMs = 4500 }) {
  return new Promise((resolve, reject) => {
    const cleanHost = String(host ?? '').trim();
    const cleanPort = Number(port) || 9100;
    if (!cleanHost) {
      reject(new Error('Printer IP / host is required for LAN ESC/POS print.'));
      return;
    }
    const socket = new net.Socket();
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(true);
    };
    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(new Error(`Printer connection timed out (${cleanHost}:${cleanPort}).`)));
    socket.on('error', (err) => finish(err));
    socket.connect(cleanPort, cleanHost, () => {
      socket.write(Buffer.from(bytes), (writeErr) => {
        if (writeErr) finish(writeErr);
        else socket.end(() => finish(null));
      });
    });
  });
}
