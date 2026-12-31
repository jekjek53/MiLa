// Общая заглушка бэкенда для пробников: /api/chat — фиксированная реплика,
// /api/tts — WAV-тон нужной длины (без обращения к Supertonic/облаку).
export function toneWav(seconds = 1.5, rate = 22050) {
  const n = Math.floor(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * (180 + (i % 400)) * i) / rate) * 0.3 * 32767), 44 + i * 2);
  return buf;
}
/**
 * LATENCY_MS — задержка на каждый кадр банка (/bank/mila/*), чтобы воспроизвести
 * медленную сеть из замера в Edge (загрузка кадра 130–240 мс). 0 — без задержки.
 */
export async function mockBackend(page, reply = "Расскажу шутку про космос. Гравитация тянет всё вниз, даже мои мысли. Понятно?") {
  const WAV = toneWav(1.6);
  const latency = Number(process.env.LATENCY_MS || 0);
  if (latency > 0) {
    await page.route(/\/bank\/mila\/.*\.webp$/, async (r) => {
      await new Promise((res) => setTimeout(res, latency * (0.6 + Math.random() * 0.8)));
      await r.continue();
    });
  }
  await page.route("**/api/tts", (r) => r.fulfill({ status: 200, contentType: "audio/wav", body: WAV }));
  await page.route("**/api/chat", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ reply }) }));
  await page.route(/\/api\/(?!tts|chat)/, (r) => r.fulfill({ status: 404, body: "" }));
}
