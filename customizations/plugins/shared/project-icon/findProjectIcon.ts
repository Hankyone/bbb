import * as fs from "node:fs";
import * as nodePath from "node:path";

export interface ProjectIconResult {
  dataUri: string | null;
  svgData: string | null;
  kind: "favicon" | "appicon" | "manifest" | "html" | "tech-stack" | "default";
}

export interface ProjectIconDirectoryEntry {
  name: string;
  isDirectory: boolean;
}

export interface ProjectIconFiles {
  existing(paths: readonly string[]): Promise<ReadonlySet<string>>;
  read(path: string, maxBytes: number | null): Promise<Buffer | null>;
  list(path: string): Promise<readonly ProjectIconDirectoryEntry[] | null>;
}

interface ExistingRequest {
  kind: "existing";
  paths: readonly string[];
  result: ReadonlySet<string>;
}

interface ReadRequest {
  kind: "read";
  path: string;
  maxBytes: number | null;
  result: Buffer | null;
}

interface ListRequest {
  kind: "list";
  path: string;
  result: readonly ProjectIconDirectoryEntry[] | null;
}

type FileRequest = ExistingRequest | ReadRequest | ListRequest;
type Discovery<T> = Generator<FileRequest, T, void>;
type LoadedIcon = { dataUri: string; svgData: string | null };
type PathApi = nodePath.PlatformPath;

const DEFAULT_RESULT: ProjectIconResult = {
  dataUri: null,
  svgData: null,
  kind: "default",
};

const ICON_MAX_BYTES = 2 * 1024 * 1024;

const ICON_MIME_TYPES: Readonly<Record<string, string>> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const SEARCH_DIRS = [
  "site",
  "web",
  "frontend",
  "client",
  "app",
  "src/app",
  "src/assets",
  "assets",
  "static",
  "site/public",
  "frontend/public",
  "web/public",
  "client/public",
  "public",
  "icons",
  "src-tauri/icons",
  "docs",
  "",
];

const MONOREPO_PUBLIC_ROOTS = ["apps", "packages"];

const VECTOR_FAVICONS = ["favicon.svg"];
const BRAND_VECTORS = ["logo.svg", "icon.svg"];
const BRAND_RASTERS = ["logo.png", "logo.webp", "icon.png"];
const RASTER_FAVICONS = ["favicon.png", "favicon.webp", "favicon.ico", "favicon-v2.ico"];
const SMALL_ICONS = [
  "favicon-32x32.png",
  "favicon-32.png",
  "icon-32x32.png",
  "icon-48x48.png",
  "icon32.png",
  "icon48.png",
];
const LARGE_ICONS = ["icon-192x192.png", "icon-128.png", "icon16.png"];
const LAST_RESORT = ["apple-touch-icon.png", "Square150x150Logo.png"];

const STATIC_ROOTS = [
  "",
  "public",
  "dist",
  "site",
  "site/public",
  "web",
  "web/public",
  "frontend",
  "frontend/public",
  "client",
  "client/public",
];

export function findProjectIcon(projectPath: string): ProjectIconResult {
  const discovery = discoverProjectIcon(projectPath);
  for (let step = discovery.next(); ; step = discovery.next()) {
    if (step.done) return step.value;
    serveFromLocalDisk(step.value);
  }
}

export async function findProjectIconInFiles(
  projectPath: string,
  files: ProjectIconFiles,
): Promise<ProjectIconResult> {
  const discovery = discoverProjectIcon(projectPath);
  for (let step = discovery.next(); ; step = discovery.next()) {
    if (step.done) return step.value;
    await serveFromFiles(step.value, files);
  }
}

function serveFromLocalDisk(request: FileRequest): void {
  if (request.kind === "existing") {
    request.result = new Set(request.paths.filter((p) => fs.existsSync(p)));
  } else if (request.kind === "read") {
    request.result = readLocalFile(request.path, request.maxBytes);
  } else {
    request.result = listLocalDirectory(request.path);
  }
}

async function serveFromFiles(
  request: FileRequest,
  files: ProjectIconFiles,
): Promise<void> {
  if (request.kind === "existing") {
    request.result = await files.existing(request.paths);
  } else if (request.kind === "read") {
    request.result = await files.read(request.path, request.maxBytes);
  } else {
    request.result = await files.list(request.path);
  }
}

function readLocalFile(filePath: string, maxBytes: number | null): Buffer | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || (maxBytes !== null && stat.size > maxBytes)) {
      return null;
    }
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
}

function listLocalDirectory(
  directory: string,
): ProjectIconDirectoryEntry[] | null {
  try {
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }));
  } catch {
    return null;
  }
}

function* existing(paths: readonly string[]): Discovery<ReadonlySet<string>> {
  if (paths.length === 0) return new Set<string>();
  const request: ExistingRequest = {
    kind: "existing",
    paths,
    result: new Set<string>(),
  };
  yield request;
  return request.result;
}

function* read(filePath: string, maxBytes: number | null): Discovery<Buffer | null> {
  const request: ReadRequest = { kind: "read", path: filePath, maxBytes, result: null };
  yield request;
  return request.result;
}

function* readText(filePath: string): Discovery<string | null> {
  return (yield* read(filePath, null))?.toString("utf-8") ?? null;
}

function* list(
  directory: string,
): Discovery<readonly ProjectIconDirectoryEntry[] | null> {
  const request: ListRequest = { kind: "list", path: directory, result: null };
  yield request;
  return request.result;
}

function projectIconPathApi(projectPath: string): PathApi {
  return nodePath.win32.isAbsolute(projectPath) &&
    !nodePath.posix.isAbsolute(projectPath)
    ? nodePath.win32
    : nodePath.posix;
}

function* discoverProjectIcon(projectPath: string): Discovery<ProjectIconResult> {
  if (!projectPath || !(yield* existing([projectPath])).has(projectPath)) {
    return DEFAULT_RESULT;
  }
  const path = projectIconPathApi(projectPath);

  const directImage = yield* findFaviconInDirectories(path, projectPath, SEARCH_DIRS);
  if (directImage) return { ...directImage, kind: "favicon" };

  const monorepoImage = yield* findFaviconInDirectories(
    path,
    projectPath,
    yield* findMonorepoPublicDirectories(path, projectPath),
  );
  if (monorepoImage) return { ...monorepoImage, kind: "favicon" };

  const htmlImage = yield* findHtmlFavicon(path, projectPath);
  if (htmlImage) return { ...htmlImage, kind: "html" };

  const xcassetsImage = yield* findXcodeAppIcon(path, projectPath);
  if (xcassetsImage) return { ...xcassetsImage, kind: "appicon" };

  const androidImage = yield* findAndroidAppIcon(path, projectPath);
  if (androidImage) return { ...androidImage, kind: "appicon" };

  const manifestImage = yield* findManifestIcon(path, projectPath);
  if (manifestImage) return { ...manifestImage, kind: "manifest" };

  const techStackIcon = yield* detectTechStackIcon(path, projectPath);
  if (techStackIcon) return { ...techStackIcon, kind: "tech-stack" };

  return DEFAULT_RESULT;
}

function* loadFirst(paths: readonly string[]): Discovery<LoadedIcon | null> {
  const found = yield* existing(paths);
  for (const filePath of paths) {
    if (!found.has(filePath)) continue;
    const loaded = yield* loadFileAsDataUri(filePath);
    if (loaded) return loaded;
  }
  return null;
}

function* loadFileAsDataUri(filePath: string): Discovery<LoadedIcon | null> {
  const ext = projectIconPathApi(filePath).extname(filePath).toLowerCase();
  const mimeType = ICON_MIME_TYPES[ext];
  if (!mimeType) return null;
  const buffer = yield* read(filePath, ICON_MAX_BYTES);
  if (!buffer || buffer.length === 0) return null;
  if (ext !== ".svg") {
    return {
      dataUri: `data:${mimeType};base64,${buffer.toString("base64")}`,
      svgData: null,
    };
  }
  const svgText = buffer.toString("utf-8");
  if (!svgText.includes("<svg")) return null;
  return {
    dataUri: `data:${mimeType};base64,${buffer.toString("base64")}`,
    svgData: svgText,
  };
}

function* findFaviconInDirectories(
  path: PathApi,
  projectPath: string,
  searchDirectories: readonly string[],
): Discovery<LoadedIcon | null> {
  const bases = searchDirectories.map((searchDir) =>
    searchDir ? path.join(projectPath, searchDir) : projectPath,
  );
  const existingBases = yield* existing(bases);
  const candidates = [
    ...VECTOR_FAVICONS,
    ...BRAND_VECTORS,
    ...brandMarkNames(path, projectPath),
    ...BRAND_RASTERS,
    ...RASTER_FAVICONS,
    ...SMALL_ICONS,
    ...LARGE_ICONS,
    ...LAST_RESORT,
  ];
  return yield* loadFirst(
    bases
      .filter((base) => existingBases.has(base))
      .flatMap((base) => candidates.map((name) => path.join(base, name))),
  );
}

function brandMarkNames(path: PathApi, projectPath: string): string[] {
  const folder = path.basename(projectPath).toLowerCase();
  const names = [folder, folder.replace(/^[^-]+-/, "")].flatMap((name) => [
    name,
    name.replace(/[^a-z0-9]+/g, ""),
  ]);
  return [
    "mark.svg",
    "logo-mark.svg",
    "brand-mark.svg",
    ...new Set(names.map((name) => `${name}-mark.svg`)),
  ];
}

function* findMonorepoPublicDirectories(
  path: PathApi,
  projectPath: string,
): Discovery<string[]> {
  const roots = MONOREPO_PUBLIC_ROOTS.map((rootName) => ({
    rootName,
    rootPath: path.join(projectPath, rootName),
  }));
  const existingRoots = yield* existing(roots.map((root) => root.rootPath));
  const directories: string[] = [];

  for (const { rootName, rootPath } of roots) {
    if (!existingRoots.has(rootPath)) continue;
    const packages = ((yield* list(rootPath)) ?? [])
      .filter((entry) => entry.isDirectory)
      .map((entry) => entry.name)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

    for (const packageName of packages) {
      directories.push(path.join(rootName, packageName, "public"));
    }
  }

  return directories;
}

function* findXcodeAppIcon(
  path: PathApi,
  projectPath: string,
): Discovery<LoadedIcon | null> {
  const searchPaths = [
    "",
    "ios/Runner",
    "macos/Runner",
    "ios",
    "macos",
    ...(yield* xcodeTargetDirectories(path, projectPath)),
  ];
  const setPaths = searchPaths.flatMap(
    (searchPath) => {
      const dir = searchPath ? path.join(projectPath, searchPath) : projectPath;
      return ["Assets.xcassets", "Images.xcassets"].flatMap((xcassetsName) =>
        ["AppIcon.appiconset", "AppIconImage.imageset"].map((setName) =>
          path.join(dir, xcassetsName, setName),
        ),
      );
    },
  );
  const existingSets = yield* existing(setPaths);

  for (const setPath of setPaths) {
    if (!existingSets.has(setPath)) continue;
    const files = ((yield* list(setPath)) ?? [])
      .map((entry) => entry.name)
      .filter((name) => name.endsWith(".png") || name.endsWith(".svg"));
    const loaded = yield* loadFirst(files.map((name) => path.join(setPath, name)));
    if (loaded) return loaded;
  }
  return null;
}

function* xcodeTargetDirectories(
  path: PathApi,
  projectPath: string,
): Discovery<string[]> {
  const projectName = path.basename(projectPath).toLowerCase();
  return ((yield* list(projectPath)) ?? [])
    .filter(
      (entry) =>
        entry.isDirectory &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules",
    )
    .map((entry) => entry.name)
    .sort((left, right) => {
      const leftFirst = left.toLowerCase() === projectName ? 0 : 1;
      const rightFirst = right.toLowerCase() === projectName ? 0 : 1;
      if (leftFirst !== rightFirst) return leftFirst - rightFirst;
      return left < right ? -1 : left > right ? 1 : 0;
    });
}

function* findAndroidAppIcon(
  path: PathApi,
  projectPath: string,
): Discovery<LoadedIcon | null> {
  const resPaths = ["app/src/main/res", "android/app/src/main/res"];
  const densities = [
    "mipmap-xhdpi",
    "mipmap-hdpi",
    "mipmap-xxhdpi",
    "mipmap-mdpi",
  ];
  const names = ["ic_launcher.png", "ic_launcher.webp", "ic_launcher_round.png"];

  return yield* loadFirst(
    resPaths.flatMap((resPath) =>
      densities.flatMap((density) =>
        names.map((name) => path.join(projectPath, resPath, density, name)),
      ),
    ),
  );
}

function manifestIconSources(text: string): string[] {
  try {
    const content = JSON.parse(text) as {
      icons?: Array<{ src?: string }> | Record<string, string>;
      action?: { default_icon?: Record<string, string> };
    };
    const icons = content.icons || content.action?.default_icon;
    if (!icons || typeof icons !== "object") return [];
    const sources = Array.isArray(icons)
      ? icons.map((icon) => icon.src)
      : Object.values(icons);
    return sources.filter((src): src is string => typeof src === "string");
  } catch {
    return [];
  }
}

function* findManifestIcon(
  path: PathApi,
  projectPath: string,
): Discovery<LoadedIcon | null> {
  const manifestPaths = [
    path.join(projectPath, "manifest.json"),
    path.join(projectPath, "public", "manifest.json"),
    path.join(projectPath, "site", "manifest.json"),
    path.join(projectPath, "web", "manifest.json"),
  ];
  const existingManifests = yield* existing(manifestPaths);
  for (const manifestPath of manifestPaths) {
    if (!existingManifests.has(manifestPath)) continue;
    const text = yield* readText(manifestPath);
    if (text === null) continue;
    const loaded = yield* loadFirst(
      manifestIconSources(text).map((rel) =>
        path.join(projectPath, rel.startsWith("/") ? rel.slice(1) : rel),
      ),
    );
    if (loaded) return loaded;
  }
  return null;
}

function hrefCandidates(
  path: PathApi,
  projectPath: string,
  htmlFileDir: string,
  href: string,
): string[] {
  const relative = href.replace(/^\//, "");
  const staticCandidates = STATIC_ROOTS.map((root) =>
    path.join(projectPath, root, relative),
  );
  return href.startsWith("/")
    ? staticCandidates
    : [path.join(htmlFileDir, href), ...staticCandidates];
}

function faviconHref(text: string): string | null {
  const relPos = text.search(/rel=["'](?:shortcut\s+)?icon["']/i);
  if (relPos === -1) return null;
  const linkStart = text.lastIndexOf("<link", relPos);
  if (linkStart === -1) return null;
  const hrefMatch = text
    .slice(linkStart, linkStart + 1000)
    .match(/href=(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
  return hrefMatch?.[1] || hrefMatch?.[2] || hrefMatch?.[3] || null;
}

function* findHtmlFavicon(
  path: PathApi,
  projectPath: string,
): Discovery<LoadedIcon | null> {
  const htmlDirs = [
    "",
    "site",
    "public",
    "site/public",
    "web",
    "frontend",
    "client",
    "app",
    "src",
    "docs",
  ];
  const htmlPaths = htmlDirs.flatMap((htmlDir) =>
    ["index.html", "index.htm"].map((htmlName) =>
      path.join(projectPath, htmlDir, htmlName),
    ),
  );
  const existingHtml = yield* existing(htmlPaths);

  for (const htmlPath of htmlPaths) {
    if (!existingHtml.has(htmlPath)) continue;
    const text = yield* readText(htmlPath);
    const href = text === null ? null : faviconHref(text);
    if (!href) continue;
    if (href.startsWith("data:")) {
      const dataUri = normalizeDataUri(href);
      if (dataUri) return { dataUri, svgData: null };
      continue;
    }
    const loaded = yield* loadFirst(
      hrefCandidates(path, projectPath, path.dirname(htmlPath), href),
    );
    if (loaded) return loaded;
  }
  return null;
}

function normalizeDataUri(uri: string): string | null {
  if (!uri.startsWith("data:image/svg+xml,")) return uri;
  try {
    const rawSvg = decodeURIComponent(uri.replace("data:image/svg+xml,", ""));
    return `data:image/svg+xml;base64,${Buffer.from(rawSvg).toString("base64")}`;
  } catch {
    return null;
  }
}

function* detectTechStackIcon(
  path: PathApi,
  projectPath: string,
): Discovery<{ dataUri: string; svgData: string } | null> {
  const pkgPaths = [
    path.join(projectPath, "package.json"),
    path.join(projectPath, "site", "package.json"),
    path.join(projectPath, "web", "package.json"),
    path.join(projectPath, "frontend", "package.json"),
    path.join(projectPath, "client", "package.json"),
  ];
  const marker = (name: string) => path.join(projectPath, name);
  const found = yield* existing([
    ...pkgPaths,
    ...[
      "Cargo.toml",
      "go.mod",
      "pyproject.toml",
      "requirements.txt",
      "Pipfile",
      "CMakeLists.txt",
      "Makefile",
    ].map(marker),
  ]);
  const has = (name: string) => found.has(marker(name));

  let pkgContent = "";
  for (const pkgPath of pkgPaths) {
    if (found.has(pkgPath)) pkgContent += (yield* readText(pkgPath)) ?? "";
  }

  if (pkgContent.includes('"next"')) return makeSvgDataUri(NEXTJS_SVG);
  if (pkgContent.includes('"react"')) return makeSvgDataUri(REACT_SVG);
  if (pkgContent.includes('"vue"')) return makeSvgDataUri(VUE_SVG);
  if (pkgContent.includes('"svelte"')) return makeSvgDataUri(SVELTE_SVG);
  if (pkgContent.includes('"@angular/core"')) return makeSvgDataUri(ANGULAR_SVG);
  if (pkgContent.includes('"typescript"')) return makeSvgDataUri(TYPESCRIPT_SVG);
  if (pkgContent) return makeSvgDataUri(NODEJS_SVG);

  if (has("Cargo.toml")) return makeSvgDataUri(RUST_SVG);
  if (has("go.mod")) return makeSvgDataUri(GO_SVG);
  if (has("pyproject.toml") || has("requirements.txt") || has("Pipfile")) {
    return makeSvgDataUri(PYTHON_SVG);
  }
  if (has("CMakeLists.txt") || has("Makefile")) return makeSvgDataUri(CPP_SVG);

  return null;
}

function makeSvgDataUri(svg: string): { dataUri: string; svgData: string } {
  return {
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
    svgData: svg,
  };
}

const REACT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-11.5 -10.23 23 20.46" width="16" height="16"><ellipse rx="11" ry="4.2" fill="none" stroke="#61dafb" stroke-width="1"/><ellipse rx="11" ry="4.2" fill="none" stroke="#61dafb" stroke-width="1" transform="rotate(60)"/><ellipse rx="11" ry="4.2" fill="none" stroke="#61dafb" stroke-width="1" transform="rotate(120)"/><circle r="2" fill="#61dafb"/></svg>`;
const NEXTJS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="16" height="16"><circle cx="90" cy="90" r="90" fill="#fff"/><path d="M149.508 157.52L69.141 54H54v72h14.4V73.837l66.925 86.873a89.66 89.66 0 0014.183-3.19z" fill="#000"/><path d="M115.2 54v72h14.4V54z" fill="#000"/></svg>`;
const VUE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 261.76 226.69" width="16" height="16"><path d="M161.096.001l-30.225 52.351L100.647.001H-.005l130.877 226.688L261.749.001z" fill="#41b883"/><path d="M161.096.001l-30.225 52.351L100.647.001H52.13l78.741 136.38L209.613.001z" fill="#34495e"/></svg>`;
const SVELTE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" width="16" height="16"><path fill="#ff3e00" d="M410.2 119.8C359.8 45.4 266 23 184.2 67.8L93.7 117.4C44 144.6 15 196.4 17.5 252.8c2.4 56.4 35.7 105.7 86.7 129.2l67.8 31.2c81.8 37.7 178.2 13 227.9-61.4 49.7-74.4 27.6-170.8-59.7-232z"/></svg>`;
const ANGULAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 250" width="16" height="16"><polygon fill="#DD0031" points="125,30 125,30 125,30 31.9,63.2 46.1,186.3 125,230 125,230 125,230 203.9,186.3 218.1,63.2"/><polygon fill="#C3002F" points="125,30 125,52.2 125,52.1 125,153.4 125,153.4 125,230 203.9,186.3 218.1,63.2"/><polygon fill="#FFFFFF" points="125,52.1 77.6,158.4 98.3,158.4 107.8,134.4 142.2,134.4 151.7,158.4 172.4,158.4"/></svg>`;
const TYPESCRIPT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="16" height="16"><rect width="100" height="100" rx="15" fill="#3178c6"/><text x="50" y="67" fill="#fff" font-family="Arial, Helvetica, sans-serif" font-size="42" font-weight="700" text-anchor="middle">TS</text></svg>`;
const NODEJS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 288" width="16" height="16"><path fill="#68a063" d="M128 0L0 74v140l128 74 128-74V74L128 0z"/><path fill="#fff" d="M128 140l50-29v58l-50 29v-58z"/></svg>`;
const RUST_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="16" height="16"><path fill="#dea584" d="M256 32C132.3 32 32 132.3 32 256s100.3 224 224 224 224-100.3 224-224S379.7 32 256 32zm0 384c-88.4 0-160-71.6-160-160s71.6-160 160-160 160 71.6 160 160-71.6 160-160 160z"/></svg>`;
const GO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="16" height="16"><path fill="#00add8" d="M128 0C57.3 0 0 57.3 0 128s57.3 128 128 128 128-57.3 128-128S198.7 0 128 0zm-20 180h-24v-24h24v24zm0-40h-24V76h24v64zm64 40h-24V76h24v104z"/></svg>`;
const PYTHON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 255" width="16" height="16"><path fill="#3776ab" d="M126.9 0C59.9 0 64.1 29 64.1 29l.1 30.1h64.1v9H38.5S0 63.6 0 130.6c0 67 33.5 64.7 33.5 64.7h20v-28.5s-.8-33.5 33.5-33.5h57.9s32.2.4 32.2-31.2V32.2S182.2 0 126.9 0z"/><path fill="#ffd43b" d="M129.1 255c67 0 62.8-29 62.8-29l-.1-30.1h-64.1v-9h89.8s38.5 4.5 38.5-62.5c0-67-33.5-64.7-33.5-64.7h-20v28.5s.8 33.5-33.5 33.5h-57.9s-32.2-.4-32.2 31.2v70.2s-5.1 32.2 50.2 32.2z"/></svg>`;
const CPP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="16" height="16"><rect width="100" height="100" rx="15" fill="#00599c"/><text x="50" y="65" font-size="45" font-weight="bold" fill="#fff" text-anchor="middle">C++</text></svg>`;
