// One small, local postcard from the first settled frame of each visited world.
// Never serialize it or request another world's assets, people or messages.
const frames = new Map<string, HTMLCanvasElement>();
let scope = "";
export function doorwayViews(backend: string, user: string) {
  const id = JSON.stringify([backend, user]);
  if (scope !== id) {
    frames.clear();
    scope = id;
  }
  return {
    get: (world: string) => scope === id ? frames.get(world) : undefined,
    capture(world: string, source: HTMLCanvasElement) {
      if (scope !== id || !source.width || !source.height) return;
      const frame = document.createElement("canvas");
      frame.width = 192;
      frame.height = 264;
      const ctx = frame.getContext("2d");
      if (!ctx) return;
      const scale = Math.max(frame.width / source.width, frame.height / source.height);
      const w = source.width * scale;
      const h = source.height * scale;
      ctx.drawImage(source, (frame.width - w) / 2, (frame.height - h) / 2, w, h);
      frames.delete(world);
      frames.set(world, frame);
      if (frames.size > 24) frames.delete(frames.keys().next().value!);
    },
  };
}

export function paintDoorway(title: string, image?: HTMLCanvasElement) {
  const card = document.createElement("canvas");
  card.width = 192;
  card.height = 264;
  const ctx = card.getContext("2d");
  if (!ctx) return;
  if (image) ctx.drawImage(image, 0, 0);
  else {
    const sky = ctx.createLinearGradient(0, 0, 0, card.height);
    sky.addColorStop(0, "#12272e");
    sky.addColorStop(1, "#27605a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, card.width, card.height);
    ctx.strokeStyle = "#efd595";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(96, 105, 35, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#efd595";
    ctx.beginPath();
    ctx.moveTo(96, 54);
    ctx.lineTo(103, 98);
    ctx.lineTo(128, 105);
    ctx.lineTo(103, 112);
    ctx.lineTo(96, 156);
    ctx.lineTo(89, 112);
    ctx.lineTo(64, 105);
    ctx.lineTo(89, 98);
    ctx.fill();
  }
  ctx.fillStyle = "rgba(9,30,32,.88)";
  ctx.fillRect(0, 190, 192, 74);
  ctx.textAlign = "center";
  ctx.fillStyle = "#efce81";
  ctx.font = "bold 11px sans-serif";
  ctx.fillText(image ? "LAST VISIT" : "DESTINATION", 96, 211);
  ctx.fillStyle = "#fff1cf";
  ctx.font = "bold 19px Georgia, serif";
  const chars = Array.from(title);
  ctx.fillText(chars.length > 24 ? chars.slice(0, 23).join("") + "…" : title, 96, 237, 166);
  ctx.strokeStyle = "#d9ba76";
  ctx.strokeRect(6, 6, 180, 252);
  return card;
}
