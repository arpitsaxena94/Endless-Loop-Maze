import { mkdir, copyFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const webDir = resolve(root, "www");
await mkdir(webDir, { recursive: true });
for (const file of ["index.html", "manifest.json", "sw.js", "icon.svg"]) {
  await copyFile(resolve(root, file), resolve(webDir, file));
}
console.log("Capacitor web assets prepared in www/.");
