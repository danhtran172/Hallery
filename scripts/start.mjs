/**
 * Starts Hallery the fast way: a production build, rebuilt only when the code changed.
 *
 *   node scripts/start.mjs            (what run.bat calls)
 *
 * `npm run dev` compiles each page on its first visit and runs React's slower development
 * build, which is fine while coding and painful for everyday use. This builds once (about a
 * minute), then reuses that build on every later start until a source file is newer.
 */
import { spawnSync, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildId = path.join(root, ".next", "BUILD_ID");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/** The newest modification time under the paths that end up in the build. */
function newestSourceTime() {
  let newest = 0;
  const visit = (target) => {
    if (!existsSync(target)) return;
    const stat = statSync(target);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(target)) {
        if (entry === "generated" || entry === "node_modules") continue;
        visit(path.join(target, entry));
      }
    } else {
      newest = Math.max(newest, stat.mtimeMs);
    }
  };
  for (const entry of ["src", "public", "prisma", "package.json", "package-lock.json", "next.config.ts", ".env"]) {
    visit(path.join(root, entry));
  }
  return newest;
}

const stale = !existsSync(buildId) || statSync(buildId).mtimeMs < newestSourceTime();
if (stale) {
  console.log("Code đã đổi — đang build bản production (khoảng 1 phút)...");
  const build = spawnSync(npm, ["run", "build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (build.status !== 0) {
    console.error("Build lỗi — xem thông báo phía trên.");
    process.exit(build.status ?? 1);
  }
} else {
  console.log("Bản build còn mới — bỏ qua bước build.");
}

console.log("Hallery chạy tại http://localhost:3000 — nhấn Ctrl+C để dừng.");
const server = spawn(npx, ["next", "start", "--port", "3000"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
server.on("exit", (code) => process.exit(code ?? 0));
