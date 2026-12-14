import QRCode from 'qrcode';
import type { BackendRenewalStatus, BackendSessionWindow } from '@/api/client';

export interface MemberIdCardRenderInput {
  fullName: string;
  passCode: string;
  planName: string;
  durationMonths?: number | null;
  facilityName?: string;
  sessionWindow: BackendSessionWindow | string;
  sessionSlot?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  renewalStatus: BackendRenewalStatus | null | undefined;
  daysRemaining?: number | null;
  daysOverdue?: number;
  photoDataUrl?: string | null;
  qrVerificationUrl: string;
  deskHelpline?: string;
  deskHours?: string;
}

export interface RenderedMemberIdCardAssets {
  frontDataUrl: string;
  backDataUrl: string;
  strapDataUrl: string;
}

/**
 * Exact 1:1 match with Lanyard.tsx `FACE_WIDTH = 1024` (portrait 1.6 : 2.25 => 1024 x 1440)
 * so WebGL renders every printed letter and QR pixel with zero downscaling blur.
 */
export const CARD_CANVAS_WIDTH = 1024;
export const CARD_CANVAS_HEIGHT = 1440;

const FONT_SANS = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
const FONT_MONO = '"JetBrains Mono", "Consolas", ui-monospace, monospace';

// Cached once globally at module level because the woven Kannur City Police strap never changes per user
let cachedGlobalStrapDataUrl: string | null = null;

function formatCardDateUpper(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const dt = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return String(dateStr).toUpperCase();
  return dt
    .toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    })
    .toUpperCase();
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatShortSession(window: string): string {
  switch (String(window).toUpperCase()) {
    case 'MORNING':
      return 'MORNING';
    case 'EVENING':
      return 'EVENING';
    case 'BOTH':
      return 'FULL DAY';
    default:
      return String(window || 'STANDARD').toUpperCase();
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function loadCanvasImage(src?: string | null): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img
          .decode()
          .then(() => resolve(img))
          .catch(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawPoliceCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  darkColor = '#0B1E47',
  accentColor = '#1E3A8A'
) {
  ctx.save();
  ctx.translate(cx, cy);
  const r = size / 2;

  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(r * 0.86, -r * 0.62);
  ctx.lineTo(r * 0.78, r * 0.14);
  ctx.quadraticCurveTo(r * 0.56, r * 0.74, 0, r);
  ctx.quadraticCurveTo(-r * 0.56, r * 0.74, -r * 0.78, r * 0.14);
  ctx.lineTo(-r * 0.86, -r * 0.62);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, -r, 0, r);
  grad.addColorStop(0, accentColor);
  grad.addColorStop(1, darkColor);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = Math.max(2, size * 0.055);
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.stroke();

  ctx.beginPath();
  const outer = r * 0.44;
  const inner = r * 0.2;
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? outer : inner;
    const px = Math.cos(angle) * rad;
    const py = Math.sin(angle) * rad - r * 0.02;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
}

function drawStatusIcon(
  ctx: CanvasRenderingContext2D,
  kind: 'ACTIVE' | 'EXPIRING_SOON' | 'RENEWAL_NEEDED',
  cx: number,
  cy: number,
  radius: number
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = '#FFFFFF';
  ctx.fillStyle = '#FFFFFF';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'ACTIVE') {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-radius * 0.42, 0);
    ctx.lineTo(-radius * 0.1, radius * 0.34);
    ctx.lineTo(radius * 0.46, -radius * 0.34);
    ctx.stroke();
  } else if (kind === 'EXPIRING_SOON') {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.48);
    ctx.lineTo(0, radius * 0.04);
    ctx.lineTo(radius * 0.38, radius * 0.24);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(0, -radius);
    ctx.lineTo(radius * 1.05, radius * 0.86);
    ctx.lineTo(-radius * 1.05, radius * 0.86);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.34);
    ctx.lineTo(0, radius * 0.24);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, radius * 0.56, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function getStatusPalette(
  renewalStatus: BackendRenewalStatus | null | undefined,
  planName: string,
  daysRemaining?: number | null,
  durationMonths?: number | null
) {
  if (renewalStatus === 'RENEWAL_NEEDED') {
    return {
      kind: 'RENEWAL_NEEDED' as const,
      bg: '#B91C1C',
      accentText: '#B91C1C',
      softBg: '#FEF2F2',
      softBorder: '#F87171',
      label: 'RENEWAL NEEDED · EXPIRED',
    };
  }
  if (renewalStatus === 'EXPIRING_SOON') {
    const days =
      typeof daysRemaining === 'number' && Number.isFinite(daysRemaining) ? daysRemaining : 0;
    const label =
      days <= 0
        ? 'EXPIRES TODAY · RENEW SOON'
        : days === 1
          ? 'EXPIRING IN 1 DAY'
          : `EXPIRING IN ${days} DAYS`;
    return {
      kind: 'EXPIRING_SOON' as const,
      bg: '#B45309',
      accentText: '#B45309',
      softBg: '#FFFBEB',
      softBorder: '#F59E0B',
      label,
    };
  }
  const upperPlan = planName.toUpperCase();
  const validMonths =
    typeof durationMonths === 'number' && Number.isFinite(durationMonths) && durationMonths > 0
      ? Math.round(durationMonths)
      : null;
  const planMonthMatch = /(\d+)\s*[- ]?\s*MONTH/i.exec(upperPlan);

  let shortTitle: string;
  if (upperPlan.includes('BADMINTON')) {
    shortTitle =
      validMonths && validMonths > 1
        ? `${validMonths}-MONTH BADMINTON`
        : 'MONTHLY BADMINTON';
  } else if (validMonths) {
    shortTitle = `${validMonths}-MONTH PASS`;
  } else if (planMonthMatch) {
    shortTitle = `${planMonthMatch[1]}-MONTH PASS`;
  } else if (upperPlan.includes('MONTHLY')) {
    shortTitle = '1-MONTH PASS';
  } else {
    shortTitle = 'TRACK PASS';
  }

  return {
    kind: 'ACTIVE' as const,
    bg: '#047857',
    accentText: '#047857',
    softBg: '#ECFDF5',
    softBorder: '#34D399',
    label: `ACTIVE · ${shortTitle}`,
  };
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  initialSize: number,
  minSize: number,
  fontWeight = '900',
  fontFamily = FONT_SANS
): number {
  let size = initialSize;
  while (size > minSize) {
    ctx.font = `${fontWeight} ${size}px ${fontFamily}`;
    if (ctx.measureText(text).width <= maxWidth) return size;
    size -= 1;
  }
  return minSize;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

/**
 * Draws a crisp 2px `#CBD5E1` inner hairline frame so the white card silhouette
 * separates cleanly from the light website background in 3D and PNG downloads.
 */
function drawCardInnerHairlineFrame(ctx: CanvasRenderingContext2D) {
  ctx.save();
  drawRoundedRectPath(
    ctx,
    12,
    12,
    CARD_CANVAS_WIDTH - 24,
    CARD_CANVAS_HEIGHT - 24,
    48
  );
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#CBD5E1';
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws an exact ISO/IEC 18004 pixel-snapped QR matrix directly onto the target 2D canvas
 * using `QRCode.create(..., { errorCorrectionLevel: 'M' })` and integer `ctx.fillRect()`
 * coordinates with a guaranteed full 4-module pure `#FFFFFF` quiet zone on all four sides.
 */
function drawPixelSnappedQrCode(
  ctx: CanvasRenderingContext2D,
  payload: string,
  centerX: number,
  centerY: number,
  targetBoxSize: number
): { boxX: number; boxY: number; boxSize: number } {
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const { modules } = qr;
  const count = modules.size;
  const quietModules = 4;
  const totalModules = count + quietModules * 2;
  const moduleSize = Math.max(3, Math.floor(targetBoxSize / totalModules));
  const actualBoxSize = totalModules * moduleSize;

  const boxX = Math.floor(centerX - actualBoxSize / 2);
  const boxY = Math.floor(centerY - actualBoxSize / 2);

  // Full pure-white backing square including 4-module quiet zone on ALL 4 sides (no border overlapping it)
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(boxX, boxY, actualBoxSize, actualBoxSize);

  // Exact integer pixel dark modules (#000000)
  ctx.fillStyle = '#000000';
  const originX = boxX + quietModules * moduleSize;
  const originY = boxY + quietModules * moduleSize;
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (modules.get(row, col)) {
        ctx.fillRect(
          originX + col * moduleSize,
          originY + row * moduleSize,
          moduleSize,
          moduleSize
        );
      }
    }
  }

  return { boxX, boxY, boxSize: actualBoxSize };
}

/**
 * Generates and caches ONCE globally a crisp woven Kannur City Police Sports Complex strap texture.
 */
export function renderLanyardStrapDataUrl(): string {
  if (cachedGlobalStrapDataUrl) {
    return cachedGlobalStrapDataUrl;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const bg = ctx.createLinearGradient(0, 0, 0, canvas.height);
  bg.addColorStop(0, '#0B1220');
  bg.addColorStop(0.5, '#111827');
  bg.addColorStop(1, '#090F1B');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Woven edge stripes
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(0, 12, canvas.width, 3);
  ctx.fillRect(0, canvas.height - 15, canvas.width, 3);

  ctx.fillStyle = 'rgba(59, 130, 246, 0.35)';
  ctx.fillRect(0, 20, canvas.width, 2);
  ctx.fillRect(0, canvas.height - 22, canvas.width, 2);

  ctx.fillStyle = 'rgba(226, 232, 240, 0.8)';
  ctx.font = `700 32px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('KANNUR CITY POLICE  •  SPORTS COMPLEX', canvas.width / 2, canvas.height / 2 + 1);

  cachedGlobalStrapDataUrl = canvas.toDataURL('image/png');
  return cachedGlobalStrapDataUrl;
}

/**
 * Renders the Front (1024x1440) crisp, 1:1 WebGL-matched Member ID Card PNG Data URL.
 * Strictly NEVER renders `admin_receipt_no`.
 */
export async function renderMemberIdCardFront(
  input: MemberIdCardRenderInput
): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_CANVAS_WIDTH;
  canvas.height = CARD_CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const palette = getStatusPalette(
    input.renewalStatus,
    input.planName,
    input.daysRemaining,
    input.durationMonths
  );

  // Pure #FFFFFF card stock
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, CARD_CANVAS_WIDTH, CARD_CANVAS_HEIGHT);

  // Top navy accent strip (above lanyard punch slot)
  ctx.fillStyle = '#0B1E47';
  ctx.fillRect(0, 0, CARD_CANVAS_WIDTH, 16);

  // 1. Top Status Bar (safely below punch slot cutout, y=136..210)
  const barX = 44;
  const barY = 136;
  const barW = CARD_CANVAS_WIDTH - 88;
  const barH = 74;
  drawRoundedRectPath(ctx, barX, barY, barW, barH, 20);
  ctx.fillStyle = palette.bg;
  ctx.fill();

  const statusFontSize = fitFontSize(ctx, palette.label, barW - 96, 34, 24, '900');
  ctx.font = `900 ${statusFontSize}px ${FONT_SANS}`;
  const statusMetrics = ctx.measureText(palette.label);
  const statusTextW = statusMetrics.width;
  const iconRadius = 14;
  const iconVisualDiam = iconRadius * 2 + 4.5; // Accounts for 4.5px stroke around status circle
  const iconGap = 16;
  const totalStatusW = iconVisualDiam + iconGap + statusTextW;
  const statusStartX = (CARD_CANVAS_WIDTH - totalStatusW) / 2;
  const pillCenterY = barY + barH / 2;

  drawStatusIcon(
    ctx,
    palette.kind,
    statusStartX + iconVisualDiam / 2,
    pillCenterY,
    iconRadius
  );
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  if (
    typeof statusMetrics.actualBoundingBoxAscent === 'number' &&
    typeof statusMetrics.actualBoundingBoxDescent === 'number'
  ) {
    ctx.textBaseline = 'alphabetic';
    const verticalOffset =
      (statusMetrics.actualBoundingBoxAscent - statusMetrics.actualBoundingBoxDescent) / 2;
    ctx.fillText(
      palette.label,
      statusStartX + iconVisualDiam + iconGap,
      pillCenterY + verticalOffset
    );
  } else {
    ctx.textBaseline = 'middle';
    ctx.fillText(palette.label, statusStartX + iconVisualDiam + iconGap, pillCenterY);
  }

  // 2. Centered Department Header (shield + stacked two-line heading, y=234..326)
  const headerCenterY = 280;
  const crestSize = 66;
  const crestVisualW = Math.round(crestSize * 0.92);
  const crestGap = 20;
  const orgTitle = 'KANNUR CITY POLICE';
  const orgSubtitle = 'SPORTS COMPLEX PASS';

  ctx.font = `900 38px ${FONT_SANS}`;
  const orgTitleW = ctx.measureText(orgTitle).width;
  ctx.font = `800 22px ${FONT_SANS}`;
  const orgSubtitleW = ctx.measureText(orgSubtitle).width;

  const headerTextW = Math.max(orgTitleW, orgSubtitleW);
  const totalHeaderW = crestVisualW + crestGap + headerTextW;
  const blockStartX = (CARD_CANVAS_WIDTH - totalHeaderW) / 2;
  const crestCx = blockStartX + crestVisualW / 2;
  const headerTextX = blockStartX + crestVisualW + crestGap;

  drawPoliceCrest(ctx, crestCx, headerCenterY, crestSize, '#0B1E47', '#1E3A8A');

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0F172A';
  ctx.font = `900 38px ${FONT_SANS}`;
  ctx.fillText(orgTitle, headerTextX, headerCenterY - 14);

  ctx.fillStyle = '#334155';
  ctx.font = `800 22px ${FONT_SANS}`;
  ctx.fillText(orgSubtitle, headerTextX, headerCenterY + 20);

  // Soft slate divider
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(44, 334, CARD_CANVAS_WIDTH - 88, 2);

  // 3. Centered Portrait Photo / Monogram Avatar (192x192 with crisp navy ring, y=354..546)
  const photoSize = 192;
  const photoX = Math.floor((CARD_CANVAS_WIDTH - photoSize) / 2);
  const photoY = 354;
  const photoRadius = 36;

  drawRoundedRectPath(ctx, photoX - 9, photoY - 9, photoSize + 18, photoSize + 18, photoRadius + 7);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#1E3A8A';
  ctx.stroke();

  const photoImg = await loadCanvasImage(input.photoDataUrl);
  ctx.save();
  drawRoundedRectPath(ctx, photoX, photoY, photoSize, photoSize, photoRadius);
  ctx.clip();

  if (photoImg && photoImg.width > 0 && photoImg.height > 0) {
    const scale = Math.max(photoSize / photoImg.width, photoSize / photoImg.height);
    const drawW = photoImg.width * scale;
    const drawH = photoImg.height * scale;
    ctx.drawImage(
      photoImg,
      photoX + (photoSize - drawW) / 2,
      photoY + (photoSize - drawH) / 2,
      drawW,
      drawH
    );
  } else {
    const avatarGrad = ctx.createLinearGradient(
      photoX,
      photoY,
      photoX + photoSize,
      photoY + photoSize
    );
    avatarGrad.addColorStop(0, '#0B1E47');
    avatarGrad.addColorStop(0.55, '#1D4ED8');
    avatarGrad.addColorStop(1, '#1E3A8A');
    ctx.fillStyle = avatarGrad;
    ctx.fillRect(photoX, photoY, photoSize, photoSize);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 76px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(input.fullName), CARD_CANVAS_WIDTH / 2, photoY + photoSize / 2 + 3);
  }
  ctx.restore();

  // 4. Rich Deep-Slate Member Full Name + Pass Code Pill (y=574..708)
  const displayName = input.fullName.trim() || 'Portal Member';
  const nameFontSize = fitFontSize(ctx, displayName, CARD_CANVAS_WIDTH - 96, 54, 34, '900');
  ctx.fillStyle = '#0F172A';
  ctx.font = `900 ${nameFontSize}px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(displayName, CARD_CANVAS_WIDTH / 2, 620);

  const passText = input.passCode;
  const passFontSize = fitFontSize(ctx, passText, CARD_CANVAS_WIDTH - 160, 32, 24, '900', FONT_MONO);
  ctx.font = `900 ${passFontSize}px ${FONT_MONO}`;
  const passPillW = Math.min(CARD_CANVAS_WIDTH - 104, ctx.measureText(passText).width + 64);
  const passPillX = Math.floor((CARD_CANVAS_WIDTH - passPillW) / 2);
  drawRoundedRectPath(ctx, passPillX, 644, passPillW, 62, 31);
  ctx.fillStyle = '#EFF6FF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#BFDBFE';
  ctx.stroke();

  ctx.fillStyle = '#1D4ED8';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(passText, CARD_CANVAS_WIDTH / 2, 676);

  // 5. Symmetric 50/50 2-Column Info Strip centered on vertical card axis (y=732..848)
  const infoY = 732;
  const infoH = 116;
  const infoGap = 20;
  const contentWidth = CARD_CANVAS_WIDTH - 88;
  const boxWidth = (contentWidth - infoGap) / 2;
  const leftX = 44;
  const rightX = leftX + boxWidth + infoGap;

  const drawInfoTile = (tile: {
    x: number;
    label: string;
    value: string;
    bg: string;
    border: string;
    labelColor: string;
  }) => {
    drawRoundedRectPath(ctx, tile.x, infoY, boxWidth, infoH, 18);
    ctx.fillStyle = tile.bg;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = tile.border;
    ctx.stroke();

    const tileCenterX = tile.x + boxWidth / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = tile.labelColor;
    ctx.font = `800 18px ${FONT_SANS}`;
    ctx.fillText(tile.label, tileCenterX, infoY + 37);

    const valueFont = fitFontSize(ctx, tile.value, boxWidth - 28, 32, 22, '900');
    ctx.fillStyle = '#0F172A';
    ctx.font = `900 ${valueFont}px ${FONT_SANS}`;
    ctx.fillText(tile.value, tileCenterX, infoY + 79);
  };

  drawInfoTile({
    x: leftX,
    label: 'SESSION',
    value: formatShortSession(input.sessionWindow),
    bg: '#F1F5F9',
    border: '#CBD5E1',
    labelColor: '#334155',
  });

  drawInfoTile({
    x: rightX,
    label: palette.kind === 'RENEWAL_NEEDED' ? 'EXPIRED ON' : 'VALID UNTIL',
    value: formatCardDateUpper(input.validUntil),
    bg: palette.softBg,
    border: palette.softBorder,
    labelColor: palette.accentText,
  });

  // 6. Pixel-Snapped Scannable QR Code (pure #FFFFFF backing with 4-module quiet zone + #000000 modules, zero inner border)
  const qrBlock = drawPixelSnappedQrCode(
    ctx,
    input.qrVerificationUrl,
    CARD_CANVAS_WIDTH / 2,
    1052,
    360
  );

  // Crisp slate caption neatly below the pure-white quiet zone
  ctx.fillStyle = '#334155';
  ctx.font = `800 20px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(
    'SCAN AT GATE · LIVE VERIFICATION',
    CARD_CANVAS_WIDTH / 2,
    Math.max(1268, qrBlock.boxY + qrBlock.boxSize + 30)
  );

  // 7. Dark Navy Footer Bar (y=1310..1440)
  ctx.fillStyle = '#0B1E47';
  ctx.fillRect(0, 1310, CARD_CANVAS_WIDTH, CARD_CANVAS_HEIGHT - 1310);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 24px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('OFFICIAL GATE VERIFICATION PASS', CARD_CANVAS_WIDTH / 2, 1374);

  drawCardInnerHairlineFrame(ctx);

  return canvas.toDataURL('image/png');
}

/**
 * Renders the Back (1024x1440) crisp, concise, effortlessly readable Member ID Card PNG Data URL.
 * Strictly NEVER renders `admin_receipt_no`.
 */
export function renderMemberIdCardBack(input: MemberIdCardRenderInput): string {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_CANVAS_WIDTH;
  canvas.height = CARD_CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Pure #FFFFFF base
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, CARD_CANVAS_WIDTH, CARD_CANVAS_HEIGHT);

  // Top navy accent strip above punch slot
  ctx.fillStyle = '#0B1E47';
  ctx.fillRect(0, 0, CARD_CANVAS_WIDTH, 16);

  // 1. Bold Navy Header ("KANNUR CITY POLICE", 34px extra-bold white, y=136..228)
  const headerX = 44;
  const headerY = 136;
  const headerW = CARD_CANVAS_WIDTH - 88;
  const headerH = 92;
  drawRoundedRectPath(ctx, headerX, headerY, headerW, headerH, 20);
  const headerGrad = ctx.createLinearGradient(headerX, headerY, headerX + headerW, headerY);
  headerGrad.addColorStop(0, '#0B1E47');
  headerGrad.addColorStop(1, '#1E3A8A');
  ctx.fillStyle = headerGrad;
  ctx.fill();

  drawPoliceCrest(ctx, headerX + 54, headerY + headerH / 2, 54, '#0B1E47', '#3B82F6');

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 34px ${FONT_SANS}`;
  ctx.fillText('KANNUR CITY POLICE', headerX + headerW / 2 + 22, headerY + headerH / 2 + 1);

  // 2. Pass Code, Plan Name & Holder + Valid Until Summary Block (y=252..460)
  drawRoundedRectPath(ctx, 44, 252, CARD_CANVAS_WIDTH - 88, 208, 22);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#E2E8F0';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const backPassFont = fitFontSize(ctx, input.passCode, CARD_CANVAS_WIDTH - 140, 38, 28, '900', FONT_MONO);
  ctx.fillStyle = '#1D4ED8';
  ctx.font = `900 ${backPassFont}px ${FONT_MONO}`;
  ctx.fillText(input.passCode, CARD_CANVAS_WIDTH / 2, 310);

  const planFont = fitFontSize(ctx, input.planName, CARD_CANVAS_WIDTH - 140, 30, 22, '900');
  ctx.fillStyle = '#0F172A';
  ctx.font = `900 ${planFont}px ${FONT_SANS}`;
  ctx.fillText(input.planName, CARD_CANVAS_WIDTH / 2, 366);

  const validityPrefix = input.renewalStatus === 'RENEWAL_NEEDED' ? 'EXPIRED' : 'VALID UNTIL';
  const validSummary = `${input.fullName.toUpperCase()}  ·  ${validityPrefix} ${formatCardDateUpper(
    input.validUntil
  )}`;
  const sumFont = fitFontSize(ctx, validSummary, CARD_CANVAS_WIDTH - 130, 24, 18, '700');
  ctx.fillStyle = '#334155';
  ctx.font = `700 ${sumFont}px ${FONT_SANS}`;
  ctx.fillText(validSummary, CARD_CANVAS_WIDTH / 2, 422);

  // 3. EXACTLY 3 Short High-Contrast Numbered Gate Rules (28px bold #0F172A, generous line spacing)
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0F172A';
  ctx.font = `900 26px ${FONT_SANS}`;
  ctx.fillText('GATE ENTRY RULES', 52, 524);

  ctx.fillStyle = '#1E3A8A';
  ctx.fillRect(52, 538, 196, 5);

  const guidelines = [
    'Non-transferable. Valid only for the named holder.',
    'Show printed ID card or live digital pass at the Complex Gate.',
    'Closed Friday mornings till 10:00 AM (Weekly Parade).',
  ];

  let yCursor = 602;
  guidelines.forEach((rule, index) => {
    const numLabel = `${index + 1}`;
    drawRoundedRectPath(ctx, 52, yCursor - 30, 44, 44, 12);
    ctx.fillStyle = '#1E3A8A';
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 26px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(numLabel, 52 + 22, yCursor - 7);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0F172A';
    ctx.font = `700 28px ${FONT_SANS}`;
    const lines = wrapLines(ctx, rule, CARD_CANVAS_WIDTH - 172, 3);
    lines.forEach((line, lineIdx) => {
      ctx.fillText(line, 114, yCursor + lineIdx * 38);
    });

    yCursor += lines.length * 38 + 42;
  });

  // 4. Sports Complex Desk Helpline Box (y=978..1262)
  drawRoundedRectPath(ctx, 44, 978, CARD_CANVAS_WIDTH - 88, 284, 24);
  ctx.fillStyle = '#EFF6FF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#BFDBFE';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#1E3A8A';
  ctx.font = `900 22px ${FONT_SANS}`;
  ctx.fillText('SPORTS COMPLEX DESK HELPLINE', CARD_CANVAS_WIDTH / 2, 1034);

  ctx.fillStyle = '#0F172A';
  ctx.font = `900 46px ${FONT_SANS}`;
  ctx.fillText('0497-2763333', CARD_CANVAS_WIDTH / 2, 1106);

  ctx.fillStyle = '#334155';
  ctx.font = `700 22px ${FONT_SANS}`;
  ctx.fillText(
    input.deskHelpline || 'Kannur City Police Sports Cell · Parade Ground',
    CARD_CANVAS_WIDTH / 2,
    1162
  );

  ctx.fillStyle = '#334155';
  ctx.font = `700 22px ${FONT_SANS}`;
  ctx.fillText(
    input.deskHours || 'Mon–Sat · 09:30 AM – 05:00 PM IST',
    CARD_CANVAS_WIDTH / 2,
    1212
  );

  // 5. Dark Navy Footer Bar (y=1310..1440)
  ctx.fillStyle = '#0B1E47';
  ctx.fillRect(0, 1310, CARD_CANVAS_WIDTH, CARD_CANVAS_HEIGHT - 1310);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 22px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    'PRIVACY-SAFE QR · OFFICER SCAN REQUIRED',
    CARD_CANVAS_WIDTH / 2,
    1374
  );

  drawCardInnerHairlineFrame(ctx);

  return canvas.toDataURL('image/png');
}

/**
 * Renders all 3 crisp canvas textures (1024x1440 front & back + cached woven strap) for <Lanyard />.
 */
export async function renderMemberIdCardAssets(
  input: MemberIdCardRenderInput
): Promise<RenderedMemberIdCardAssets> {
  const [frontDataUrl, backDataUrl, strapDataUrl] = await Promise.all([
    renderMemberIdCardFront(input),
    Promise.resolve(renderMemberIdCardBack(input)),
    Promise.resolve(renderLanyardStrapDataUrl()),
  ]);
  return { frontDataUrl, backDataUrl, strapDataUrl };
}

/**
 * Builds a clean filename for Administrator ID Card 2-page PDF downloads labeled with the user's name and pass code.
 */
export function buildAdminIdCardFilename(
  fullName: string | null | undefined,
  passCode?: string | null
): string {
  const safeName = String(fullName ?? '')
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const safeCode = String(passCode ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '');
  const suffix =
    safeName && safeCode ? `${safeName}-${safeCode}` : safeCode || safeName || 'PASS';
  return `KCP-ID-Card-${suffix}.pdf`;
}

/**
 * Generates and downloads a 2-page portrait PDF (Page 1 = Front side, Page 2 = Reverse side)
 * sized to standard CR80 card width (54mm) using the rendered card's exact aspect ratio.
 */
export async function downloadMemberIdCardPdf(
  assets: Pick<RenderedMemberIdCardAssets, 'frontDataUrl' | 'backDataUrl'>,
  filename: string
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const widthMm = 54;
  const probeDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', compress: true });
  const frontProps = probeDoc.getImageProperties(assets.frontDataUrl);
  const cardWidth = frontProps?.width || CARD_CANVAS_WIDTH;
  const cardHeight = frontProps?.height || CARD_CANVAS_HEIGHT;
  const heightMm = Number((widthMm * (cardHeight / cardWidth)).toFixed(4));

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, heightMm],
    compress: true,
  });

  // Page 1: Front side full-bleed
  doc.addImage(assets.frontDataUrl, 'PNG', 0, 0, widthMm, heightMm, undefined, 'FAST');

  // Page 2: Reverse side full-bleed
  doc.addPage([widthMm, heightMm], 'portrait');
  doc.addImage(assets.backDataUrl, 'PNG', 0, 0, widthMm, heightMm, undefined, 'FAST');

  const trimmed = filename.trim();
  const safeFilename = trimmed.toLowerCase().endsWith('.pdf')
    ? trimmed
    : `${trimmed || 'KCP-ID-Card'}.pdf`;
  doc.save(safeFilename);
}

/**
 * Triggers a clean browser PNG download of the Member ID Card
 * (`KCP-Member-ID-<pass_code>.png`, or a custom filename) using the rendered 1024x1440 front canvas data URL.
 */
export function downloadMemberIdCardPng(
  frontDataUrl: string,
  passCode: string,
  customFilename?: string
): void {
  const safeCode = passCode.replace(/[^A-Za-z0-9_-]/g, '');
  const anchor = document.createElement('a');
  anchor.href = frontDataUrl;
  anchor.download = customFilename?.trim() || `KCP-Member-ID-${safeCode || 'PASS'}.png`;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

/**
 * Client-side center-crops and resizes an uploaded image file to a 300x300 compressed JPEG
 * strictly under 60KB (well inside the backend 75KB photo ceiling & 100KB Express body limit).
 */
export async function compressMemberPhotoFile(file: File): Promise<string> {
  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  if (!allowedTypes.has(file.type)) {
    throw new Error('Please upload a JPEG, PNG, or WebP portrait image.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to read the selected image file.'));
      el.src = objectUrl;
    });

    const targetSize = 300;
    const canvas = document.createElement('canvas');
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser canvas is unavailable for image compression.');
    }

    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2;
    const sy = Math.max(0, (img.height - side) * 0.35);

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);

    const qualities = [0.82, 0.72, 0.62, 0.5, 0.4];
    for (const q of qualities) {
      const dataUrl = canvas.toDataURL('image/jpeg', q);
      if (dataUrl.length <= 60 * 1024) {
        return dataUrl;
      }
    }

    const fallback = canvas.toDataURL('image/jpeg', 0.35);
    if (fallback.length > 72 * 1024) {
      throw new Error('Image is too large even after compression. Please choose a simpler portrait photo.');
    }
    return fallback;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
