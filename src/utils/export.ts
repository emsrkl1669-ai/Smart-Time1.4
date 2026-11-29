import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import { AttendanceRecord, User } from '../types';
import { getThaiDateTime } from './thaiTime';

const THAI_CANVAS_FONT = 'Kanit, "Noto Sans Thai", "Sarabun", "Thonburi", "Leelawadee UI", "Segoe UI", sans-serif';

export function triggerBrowserDownload(contentOrUrl: Blob | string, filename: string): void {
  if (typeof document === 'undefined') return;
  let blobUrl: string | null = null;
  let href = '';

  try {
    if (contentOrUrl instanceof Blob) {
      blobUrl = URL.createObjectURL(contentOrUrl);
      href = blobUrl;
    } else if (typeof contentOrUrl === 'string' && contentOrUrl.startsWith('data:')) {
      const commaIdx = contentOrUrl.indexOf(',');
      if (commaIdx !== -1) {
        const meta = contentOrUrl.slice(5, commaIdx);
        const mime = meta.split(';')[0] || 'application/octet-stream';
        const isBase64 = meta.includes(';base64');
        const payload = contentOrUrl.slice(commaIdx + 1);
        if (isBase64) {
          const byteChars = atob(payload);
          const byteArrays = new Uint8Array(byteChars.length);
          for (let i = 0; i < byteChars.length; i++) {
            byteArrays[i] = byteChars.charCodeAt(i);
          }
          const blob = new Blob([byteArrays], { type: mime });
          blobUrl = URL.createObjectURL(blob);
          href = blobUrl;
        } else {
          const blob = new Blob([decodeURIComponent(payload)], { type: mime });
          blobUrl = URL.createObjectURL(blob);
          href = blobUrl;
        }
      } else {
        href = contentOrUrl;
      }
    } else {
      href = contentOrUrl;
    }
  } catch {
    href = typeof contentOrUrl === 'string' ? contentOrUrl : '';
  }

  if (!href) return;

  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();

  setTimeout(() => {
    try {
      if (link.parentNode) {
        document.body.removeChild(link);
      }
    } catch {}
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
    }
  }, 10000);
}

function getRecordQrVerifyValue(r: AttendanceRecord): string {
  const code = r.qrVerificationCode || `ST-${(r.date || '').replace(/-/g, '')}-${r.id.slice(-6).toUpperCase()}`;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return origin ? `${origin}/api/attendance/verify/${code}` : code;
}

export function exportToExcel(records: AttendanceRecord[], filename = 'attendance_report.xlsx') {
  const rows = records.map((r, index) => ({
    'ลำดับ': index + 1,
    'วันที่': r.date,
    'เวลา': r.time,
    'ชื่อ-นามสกุล': r.userName,
    'สิทธิ์/บทบาท': r.userRole === 'volunteer' ? 'อาสาสมัคร' : r.userRole === 'admin' ? 'ผู้ดูแลระบบ' : 'พนักงาน',
    'แผนก/สังกัด': r.departmentName,
    'ประเภท': r.type === 'check_in' ? 'เข้างาน (Check-In)' : 'ออกงาน (Check-Out)',
    'สถานที่บันทึก': r.locationName,
    'ที่อยู่พิกัด': r.address || r.locationName || '-',
    'จุดปฏิบัติงาน (Admin)': r.workLocationName || '-',
    'สถานะรัศมีพิกัด': r.isWithinGeofence
      ? 'อยู่ในจุดพิกัด'
      : r.distanceFromLocationMeters
      ? `นอกรัศมี (${r.distanceFromLocationMeters} ม.)`
      : '-',
    'ละติจูด': r.latitude,
    'ลองจิจูด': r.longitude,
    'แผนที่ Google Maps': `https://www.google.com/maps?q=${r.latitude},${r.longitude}`,
    'รูปถ่ายยืนยันตัวตน': r.photo ? 'มีรูปถ่ายแนบในระบบ' : 'ไม่มีรูปถ่าย',
    'IP Address': r.ipAddress || '-',
    'อุปกรณ์ที่ใช้งาน': r.deviceInfo || r.deviceOs || '-',
    'หมายเหตุ/ภารกิจ': r.note || '-',
    'รหัสยืนยัน QR Code': r.qrVerificationCode || `ST-${(r.date || '').replace(/-/g, '')}-${r.id.slice(-6).toUpperCase()}`,
    'ลิงก์ตรวจยืนยัน QR': getRecordQrVerifyValue(r),
    'สถานะ LINE': r.lineNotificationStatus === 'sent' ? 'ส่งแล้ว' : r.lineNotificationStatus === 'simulated' ? 'จำลอง' : 'ปิด',
    'รูปแบบการบันทึก': r.isOfflineRecord ? 'ออฟไลน์ (ซิงค์แล้ว)' : 'ออนไลน์',
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet['!cols'] = [
    { wch: 6 },
    { wch: 12 },
    { wch: 10 },
    { wch: 24 },
    { wch: 14 },
    { wch: 22 },
    { wch: 18 },
    { wch: 30 },
    { wch: 34 },
    { wch: 24 },
    { wch: 18 },
    { wch: 12 },
    { wch: 12 },
    { wch: 38 },
    { wch: 20 },
    { wch: 16 },
    { wch: 22 },
    { wch: 28 },
    { wch: 20 },
    { wch: 42 },
    { wch: 12 },
    { wch: 18 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'รายงานการลงเวลา');
  XLSX.writeFile(workbook, filename);
}

export function exportPersonnelToExcel(users: User[], filename = `personnel_directory_${getThaiDateTime().dateStr}.xlsx`) {
  const rows = users.map((u, idx) => ({
    'ลำดับ': idx + 1,
    'รหัสพนักงาน/อาสา': u.employeeCode || '-',
    'Username': u.username,
    'ชื่อ-นามสกุล': u.fullName,
    'สิทธิ์การใช้งาน': u.role === 'admin' ? 'ผู้ดูแลระบบ' : u.role === 'volunteer' ? 'อาสาสมัคร' : 'พนักงาน',
    'แผนก/สังกัด': u.departmentName || '-',
    'ตำแหน่ง': u.position || '-',
    'เบอร์โทรศัพท์': u.phoneNumber || '-',
    'สถานะ': u.status === 'active' ? 'ใช้งานปกติ' : 'ระงับสิทธิ์',
    'วันที่เริ่มงาน': u.startDate || '-',
    'วันหมดอายุสมาชิก': u.membershipExpiryDate || 'ไม่มีกำหนด',
    'จุดปฏิบัติงานประจำ': u.assignedLocationName || '-',
    'จำนวนเอกสารแนบ': Array.isArray(u.documents) ? u.documents.length : 0,
    'เข้าสู่ระบบล่าสุด': u.lastLoginAt ? getThaiDateTime(u.lastLoginAt).formattedDateTime : '-',
    'IP ล่าสุด': u.lastLoginIp || '-',
    'อุปกรณ์ล่าสุด': u.lastLoginDevice || '-',
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet['!cols'] = [
    { wch: 6 },
    { wch: 16 },
    { wch: 16 },
    { wch: 24 },
    { wch: 14 },
    { wch: 20 },
    { wch: 22 },
    { wch: 15 },
    { wch: 12 },
    { wch: 14 },
    { wch: 16 },
    { wch: 28 },
    { wch: 14 },
    { wch: 22 },
    { wch: 16 },
    { wch: 24 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'บุคลากรทั้งหมด');
  XLSX.writeFile(workbook, filename);
}

export function exportToCSV(records: AttendanceRecord[], filename = 'attendance_report.csv') {
  const headers = [
    'ลำดับ',
    'วันที่',
    'เวลา',
    'ชื่อ-นามสกุล',
    'บทบาท',
    'แผนก',
    'ประเภท',
    'สถานที่',
    'ที่อยู่พิกัด',
    'จุดปฏิบัติงาน',
    'สถานะรัศมี',
    'ละติจูด',
    'ลองจิจูด',
    'Google Maps',
    'IP Address',
    'อุปกรณ์',
    'หมายเหตุ',
    'รหัสยืนยัน QR',
    'สถานะ LINE',
    'โหมดการบันทึก',
  ];

  const csvRows = records.map((r, i) => [
    i + 1,
    `"${r.date}"`,
    `"${r.time}"`,
    `"${r.userName.replace(/"/g, '""')}"`,
    `"${r.userRole === 'volunteer' ? 'อาสาสมัคร' : r.userRole === 'admin' ? 'ผู้ดูแลระบบ' : 'พนักงาน'}"`,
    `"${r.departmentName.replace(/"/g, '""')}"`,
    `"${r.type === 'check_in' ? 'เข้างาน' : 'ออกงาน'}"`,
    `"${r.locationName.replace(/"/g, '""')}"`,
    `"${(r.address || r.locationName || '-').replace(/"/g, '""')}"`,
    `"${(r.workLocationName || '-').replace(/"/g, '""')}"`,
    `"${r.isWithinGeofence ? 'อยู่ในจุดพิกัด' : 'นอกรัศมี'}"`,
    r.latitude,
    r.longitude,
    `"https://www.google.com/maps?q=${r.latitude},${r.longitude}"`,
    `"${(r.ipAddress || '-').replace(/"/g, '""')}"`,
    `"${(r.deviceInfo || r.deviceOs || '-').replace(/"/g, '""')}"`,
    `"${(r.note || '-').replace(/"/g, '""')}"`,
    `"${r.qrVerificationCode || `ST-${(r.date || '').replace(/-/g, '')}-${r.id.slice(-6).toUpperCase()}`}"`,
    `"${r.lineNotificationStatus}"`,
    `"${r.isOfflineRecord ? 'ออฟไลน์' : 'ออนไลน์'}"`,
  ]);

  const csvContent = '\uFEFF' + [headers.join(','), ...csvRows.map((e) => e.join(','))].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  triggerBrowserDownload(blob, filename);
}

function loadImageAsync(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function generateQrImageAsync(text: string): Promise<HTMLImageElement | null> {
  try {
    const dataUrl = await QRCode.toDataURL(text, {
      width: 140,
      margin: 1,
      errorCorrectionLevel: 'M',
    });
    return await loadImageAsync(dataUrl);
  } catch {
    return null;
  }
}

function truncateTextToFit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (!text) return '-';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 2 && ctx.measureText(trimmed + '...').width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed + '...';
}

export async function exportToPDF(
  records: AttendanceRecord[],
  filename = `SmartTime-Attendance-${getThaiDateTime().dateStr}.pdf`,
  title = 'รายงานการลงเวลาเข้า-ออกงาน (Smart Time Attendance)'
): Promise<void> {
  try {
    if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
      await (document as any).fonts.ready;
    }
  } catch {}

  const PAGE_W = 1654;
  const PAGE_H = 1169;
  const MARGIN = 44;
  const TABLE_W = PAGE_W - MARGIN * 2;
  const ROWS_PER_PAGE = 8;
  const ROW_H = 92;

  const thaiNow = getThaiDateTime();
  const totalCheckIns = records.filter((r) => r.type === 'check_in').length;
  const totalCheckOuts = records.filter((r) => r.type === 'check_out').length;
  const volunteersCount = records.filter((r) => r.userRole === 'volunteer').length;

  const loadedImages = await Promise.all(records.map((r) => loadImageAsync(r.photo)));
  const rowQrImages = await Promise.all(
    records.map((r) => generateQrImageAsync(getRecordQrVerifyValue(r)))
  );
  const reportQrPayload = `SMART-TIME-REPORT|${thaiNow.dateStr}|${thaiNow.timeStr}|ROWS:${records.length}`;
  const headerQrImage = await generateQrImageAsync(reportQrPayload);

  const totalPages = Math.max(1, Math.ceil(records.length / ROWS_PER_PAGE));
  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });
  const pdfW = pdf.internal.pageSize.getWidth();
  const pdfH = pdf.internal.pageSize.getHeight();

  const cols = [
    { label: 'ลำดับ', width: 52, align: 'center' as const },
    { label: 'รูปถ่าย', width: 110, align: 'center' as const },
    { label: 'วัน-เวลา', width: 135, align: 'left' as const },
    { label: 'ชื่อ - แผนก', width: 215, align: 'left' as const },
    { label: 'ประเภท', width: 96, align: 'center' as const },
    { label: 'สถานที่ / พิกัด GPS / อุปกรณ์-IP', width: 520, align: 'left' as const },
    { label: 'หมายเหตุ / ภารกิจ', width: 290, align: 'left' as const },
    {
      label: 'QR ยืนยัน',
      width: TABLE_W - (52 + 110 + 135 + 215 + 96 + 520 + 290),
      align: 'center' as const,
    },
  ];

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);

    // Header Banner
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(MARGIN, MARGIN, TABLE_W, 96);
    ctx.fillStyle = '#10b981';
    ctx.fillRect(MARGIN, MARGIN, 10, 96);

    ctx.fillStyle = '#34d399';
    ctx.font = `bold 25px ${THAI_CANVAS_FONT}`;
    ctx.fillText(title, MARGIN + 28, MARGIN + 40);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `15px ${THAI_CANVAS_FONT}`;
    ctx.fillText(
      `พิมพ์เมื่อ: ${thaiNow.fullThaiDate} เวลา ${thaiNow.timeStr} น. (GMT+7)  •  ฐานข้อมูลกลางองค์กร & Firebase (smart-time-ca6f9)`,
      MARGIN + 28,
      MARGIN + 70
    );

    if (headerQrImage) {
      const qx = PAGE_W - MARGIN - 88;
      const qy = MARGIN + 10;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(qx - 3, qy - 3, 82, 82);
      ctx.drawImage(headerQrImage, qx, qy, 76, 76);
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `bold 15px ${THAI_CANVAS_FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`หน้า ${pageIdx + 1} / ${totalPages}`, PAGE_W - MARGIN - 110, MARGIN + 44);
    ctx.textAlign = 'left';

    let cursorY = MARGIN + 112;

    if (pageIdx === 0) {
      const cardGap = 16;
      const cardW = (TABLE_W - cardGap * 3) / 4;
      const kpis = [
        { label: 'รายการลงเวลาทั้งหมด', value: `${records.length} รายการ`, bg: '#f1f5f9', fg: '#0f172a' },
        { label: 'บันทึกเข้างาน (Check-In)', value: `${totalCheckIns} ครั้ง`, bg: '#ecfdf5', fg: '#047857' },
        { label: 'บันทึกออกงาน (Check-Out)', value: `${totalCheckOuts} ครั้ง`, bg: '#fff1f2', fg: '#be123c' },
        { label: 'อาสาสมัครกู้ชีพ-กู้ภัย', value: `${volunteersCount} รายการ`, bg: '#eff6ff', fg: '#1d4ed8' },
      ];
      kpis.forEach((k, idx) => {
        const x = MARGIN + idx * (cardW + cardGap);
        ctx.fillStyle = k.bg;
        ctx.fillRect(x, cursorY, cardW, 60);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, cursorY, cardW, 60);

        ctx.fillStyle = '#475569';
        ctx.font = `14px ${THAI_CANVAS_FONT}`;
        ctx.fillText(k.label, x + 16, cursorY + 23);

        ctx.fillStyle = k.fg;
        ctx.font = `bold 21px ${THAI_CANVAS_FONT}`;
        ctx.fillText(k.value, x + 16, cursorY + 50);
      });
      cursorY += 76;
    }

    // Table Header
    const TH_H = 44;
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(MARGIN, cursorY, TABLE_W, TH_H);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    ctx.strokeRect(MARGIN, cursorY, TABLE_W, TH_H);

    ctx.fillStyle = '#1e293b';
    ctx.font = `bold 15px ${THAI_CANVAS_FONT}`;
    let colX = MARGIN;
    for (const col of cols) {
      if (col.align === 'center') {
        ctx.textAlign = 'center';
        ctx.fillText(col.label, colX + col.width / 2, cursorY + 28);
        ctx.textAlign = 'left';
      } else {
        ctx.fillText(col.label, colX + 12, cursorY + 28);
      }
      ctx.beginPath();
      ctx.moveTo(colX, cursorY);
      ctx.lineTo(colX, cursorY + TH_H);
      ctx.stroke();
      colX += col.width;
    }
    cursorY += TH_H;

    const startIdx = pageIdx * ROWS_PER_PAGE;
    const pageRecords = records.slice(startIdx, startIdx + ROWS_PER_PAGE);

    if (pageRecords.length === 0) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(MARGIN, cursorY, TABLE_W, 120);
      ctx.strokeStyle = '#cbd5e1';
      ctx.strokeRect(MARGIN, cursorY, TABLE_W, 120);
      ctx.fillStyle = '#64748b';
      ctx.font = `18px ${THAI_CANVAS_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('ยังไม่มีรายการบันทึกการลงเวลาในระบบ', PAGE_W / 2, cursorY + 68);
      ctx.textAlign = 'left';
    } else {
      pageRecords.forEach((rec, i) => {
        const globalIdx = startIdx + i;
        const rowY = cursorY + i * ROW_H;

        ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#f8fafc';
        ctx.fillRect(MARGIN, rowY, TABLE_W, ROW_H);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.strokeRect(MARGIN, rowY, TABLE_W, ROW_H);

        let rx = MARGIN;

        // Col 1: Index
        ctx.fillStyle = '#334155';
        ctx.font = `bold 15px ${THAI_CANVAS_FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(String(globalIdx + 1), rx + cols[0].width / 2, rowY + 50);
        ctx.textAlign = 'left';
        rx += cols[0].width;

        // Col 2: Photo thumbnail
        const img = loadedImages[globalIdx];
        if (img) {
          const boxW = 92;
          const boxH = 62;
          const imgX = rx + (cols[1].width - boxW) / 2;
          const imgY = rowY + (ROW_H - boxH) / 2;
          ctx.drawImage(img, imgX, imgY, boxW, boxH);
          ctx.strokeStyle = '#94a3b8';
          ctx.strokeRect(imgX, imgY, boxW, boxH);
        } else {
          ctx.fillStyle = '#94a3b8';
          ctx.font = `12px ${THAI_CANVAS_FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText('ไม่มีรูป', rx + cols[1].width / 2, rowY + 50);
          ctx.textAlign = 'left';
        }
        rx += cols[1].width;

        // Col 3: Date & Time
        ctx.fillStyle = '#0f172a';
        ctx.font = `bold 15px ${THAI_CANVAS_FONT}`;
        ctx.fillText(rec.date || '-', rx + 12, rowY + 38);
        ctx.fillStyle = '#475569';
        ctx.font = '14px monospace';
        ctx.fillText(`${rec.time || '-'} น.`, rx + 12, rowY + 62);
        rx += cols[2].width;

        // Col 4: Name + Role + Dept
        ctx.fillStyle = '#0f172a';
        ctx.font = `bold 15px ${THAI_CANVAS_FONT}`;
        ctx.fillText(truncateTextToFit(ctx, rec.userName, cols[3].width - 20), rx + 12, rowY + 32);
        const roleLabel =
          rec.userRole === 'volunteer' ? 'อาสาสมัคร' : rec.userRole === 'admin' ? 'ผู้ดูแลระบบ' : 'พนักงาน';
        ctx.fillStyle = rec.userRole === 'volunteer' ? '#047857' : '#4338ca';
        ctx.font = `13px ${THAI_CANVAS_FONT}`;
        ctx.fillText(
          truncateTextToFit(ctx, `${roleLabel} • ${rec.departmentName || '-'}`, cols[3].width - 20),
          rx + 12,
          rowY + 58
        );
        rx += cols[3].width;

        // Col 5: Type
        const isCheckIn = rec.type === 'check_in';
        ctx.fillStyle = isCheckIn ? '#059669' : '#dc2626';
        ctx.font = `bold 15px ${THAI_CANVAS_FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(isCheckIn ? 'เข้างาน' : 'ออกงาน', rx + cols[4].width / 2, rowY + 50);
        ctx.textAlign = 'left';
        rx += cols[4].width;

        // Col 6: Location + GPS + IP/Device
        ctx.fillStyle = '#0f172a';
        ctx.font = `bold 14px ${THAI_CANVAS_FONT}`;
        ctx.fillText(truncateTextToFit(ctx, rec.locationName || '-', cols[5].width - 22), rx + 12, rowY + 28);
        ctx.fillStyle = '#0369a1';
        ctx.font = '13px monospace';
        const latStr = typeof rec.latitude === 'number' ? rec.latitude.toFixed(6) : '-';
        const lonStr = typeof rec.longitude === 'number' ? rec.longitude.toFixed(6) : '-';
        ctx.fillText(`GPS: ${latStr}, ${lonStr}  (${rec.isWithinGeofence ? 'ในพื้นที่' : 'นอกรัศมี'})`, rx + 12, rowY + 52);
        ctx.fillStyle = '#475569';
        ctx.font = `12px ${THAI_CANVAS_FONT}`;
        ctx.fillText(
          truncateTextToFit(ctx, `IP: ${rec.ipAddress || '-'} • อุปกรณ์: ${rec.deviceInfo || rec.deviceOs || '-'}`, cols[5].width - 22),
          rx + 12,
          rowY + 74
        );
        rx += cols[5].width;

        // Col 7: Note / Mission
        ctx.fillStyle = '#334155';
        ctx.font = `13px ${THAI_CANVAS_FONT}`;
        ctx.fillText(truncateTextToFit(ctx, rec.note || '-', cols[6].width - 20), rx + 12, rowY + 42);
        ctx.fillStyle = '#64748b';
        ctx.font = '11px monospace';
        ctx.fillText(
          rec.qrVerificationCode || `ST-${(rec.date || '').replace(/-/g, '')}-${rec.id.slice(-6).toUpperCase()}`,
          rx + 12,
          rowY + 66
        );
        rx += cols[6].width;

        // Col 8: Scannable QR Verification Code
        const qrImg = rowQrImages[globalIdx];
        if (qrImg) {
          const qrSize = 68;
          const qx = rx + (cols[7].width - qrSize) / 2;
          const qy = rowY + (ROW_H - qrSize) / 2;
          ctx.drawImage(qrImg, qx, qy, qrSize, qrSize);
        }

        // Draw vertical separators
        let gx = MARGIN;
        ctx.strokeStyle = '#cbd5e1';
        for (const col of cols) {
          ctx.beginPath();
          ctx.moveTo(gx, rowY);
          ctx.lineTo(gx, rowY + ROW_H);
          ctx.stroke();
          gx += col.width;
        }
      });
    }

    if (pageIdx === totalPages - 1) {
      const footY = PAGE_H - MARGIN - 58;
      ctx.fillStyle = '#334155';
      ctx.font = `14px ${THAI_CANVAS_FONT}`;
      const sigPositions = [MARGIN + 150, PAGE_W / 2, PAGE_W - MARGIN - 150];
      const sigLabels = ['( ผู้จัดทำรายงาน )', '( หัวหน้าแผนก / ฝ่าย )', '( ผู้ดูแลระบบ / Admin )'];
      sigPositions.forEach((sx, idx) => {
        ctx.textAlign = 'center';
        ctx.fillText('ลงชื่อ ............................................................', sx, footY + 16);
        ctx.fillText(sigLabels[idx], sx, footY + 40);
      });
      ctx.textAlign = 'left';
    }

    const pageImgData = canvas.toDataURL('image/jpeg', 0.92);
    if (pageIdx > 0) {
      pdf.addPage();
    }
    pdf.addImage(pageImgData, 'JPEG', 0, 0, pdfW, pdfH);
  }

  pdf.save(filename);
}

export function printAttendanceReport(records: AttendanceRecord[], title = 'รายงานการลงเวลาเข้า-ออกงาน') {
  const filename = `รายงานการลงเวลา_${getThaiDateTime().dateStr}.pdf`;
  void exportToPDF(records, filename, title);
}
