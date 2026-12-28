#!/usr/bin/env node
/**
 * Re-apply this fork's Intel macOS changes on top of an upstream release tag.
 *
 * Sync branches are built from upstream's tag plus these edits, so upstream
 * refactors of the desktop or CLI packaging scripts never have to be merged
 * against old fork copies. Every edit is exact-match: if upstream changes an
 * anchor this script fails loudly instead of silently dropping a patch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function editFile(relativePath, edits) {
  const filePath = path.join(repoRoot, relativePath);
  let text = fs.readFileSync(filePath, "utf8");
  for (const [label, search, replacement] of edits) {
    const first = text.indexOf(search);
    if (first === -1) {
      throw new Error(`${relativePath}: patch anchor not found (${label})`);
    }
    if (text.indexOf(search, first + 1) !== -1) {
      throw new Error(`${relativePath}: patch anchor is ambiguous (${label})`);
    }
    text = text.slice(0, first) + replacement + text.slice(first + search.length);
    console.log(`patched ${relativePath}: ${label}`);
  }
  fs.writeFileSync(filePath, text);
}

// Point the CLI updater and installer at the fork, and let pinned runtimes use
// the Node-bundled darwin-x64 archive.
editFile("packages/shared/src/cliRelease.ts", [
  [
    "release repository",
    'const CLI_RELEASE_REPOSITORY = "pingdotgg/t3code";',
    'const CLI_RELEASE_REPOSITORY = "Coder-soft/t3code";',
  ],
  [
    "darwin-x64 archive key",
    'const CLI_ARCHIVE_PLATFORM_KEYS = [\n  "darwin-arm64",\n',
    'const CLI_ARCHIVE_PLATFORM_KEYS = [\n  "darwin-arm64",\n  "darwin-x64",\n',
  ],
]);

editFile("scripts/install.sh", [
  [
    "default repository",
    'repo="pingdotgg/t3code"',
    '# Forked installer: this fork publishes the darwin-x64 build this machine can\n# actually run. Override T3CODE_REPO to point at upstream or another fork.\nrepo="${T3CODE_REPO:-Coder-soft/t3code}"',
  ],
]);

// Electron 43 (the newest Electron that launches on macOS 12 Monterey) has an
// ASAR shim that answers bigint lstat with plain Stats (no `mtimeNs`), so
// Effect's FileSystem.stat cannot serve the web client from inside app.asar.
// Keep the client as real files in app.asar.unpacked and point the desktop at
// them on macOS.
editFile("apps/desktop/src/app/DesktopEnvironment.ts", [
  [
    "unpacked macOS client assets dir",
    [
      '    backendEntryPath: path.join(serverRoot, "apps/server/dist/bin.mjs"),',
      '    clientAssetsDir: path.join(serverRoot, "apps/server/dist/client"),',
    ].join("\n"),
    [
      '    backendEntryPath: path.join(serverRoot, "apps/server/dist/bin.mjs"),',
      "    // Electron 43's ASAR shim answers bigint lstat with plain Stats (no",
      "    // `mtimeNs`), so Effect's FileSystem.stat fails on anything inside",
      "    // app.asar. macOS packages the web client as real files in the archive's",
      "    // `.unpacked` sibling (see asarUnpack in scripts/build-desktop-artifact.ts).",
      "    clientAssetsDir:",
      '      input.isPackaged && input.platform === "darwin" && serverRoot.endsWith(".asar")',
      '        ? path.join(`${serverRoot}.unpacked`, "apps/server/dist/client")',
      '        : path.join(serverRoot, "apps/server/dist/client"),',
    ].join("\n"),
  ],
]);

editFile("scripts/build-desktop-artifact.ts", [
  [
    "unpack macOS web client",
    [
      '            ...(platform === "mac"',
      '              ? ["apps/server/dist/client/assets/*.{otf,ttf,woff,woff2,glb}", ...officeUnpack]',
      "              : []),",
    ].join("\n"),
    [
      "            // Electron 43's ASAR shim answers bigint lstat with plain Stats, so",
      "            // macOS unpacks the whole web client for DesktopEnvironment.",
      '            ...(platform === "mac"',
      "              ? [",
      '                  "apps/server/dist/client/**",',
      '                  "apps/server/dist/client/assets/*.{otf,ttf,woff,woff2,glb}",',
      "                  ...officeUnpack,",
      "                ]",
      "              : []),",
    ].join("\n"),
  ],
]);

// Upstream's darwin-x64 CLI archive cannot use Node single-executables (they
// segfault on x64 macOS and Node 26 needs macOS 13.5+). Add a Node-bundled
// archive mode that the Intel workflow drives with an extracted Node 24.
const nodeLauncher = `/**
 * POSIX launcher for the Node-bundled archive used where SEA is unavailable
 * (x64 macOS). Resolve the installer symlink first, then exec the bundled Node
 * on the server bundle beside it.
 */
const bundledNodeLauncher = \`#!/bin/sh
# Keep the invoked path (usually the ~/.local/bin symlink) so t3 update can
# repoint it. $target is rewritten below while resolving symlinks.
launcher="$0"
target="$0"
while [ -L "$target" ]; do
  link="$(/usr/bin/readlink "$target")"
  case "$link" in
    /*) target="$link" ;;
    *) target="$(/usr/bin/dirname "$target")/$link" ;;
  esac
done
here="$(CDPATH= cd -- "$(/usr/bin/dirname -- "$target")" && pwd)"
export T3CODE_LAUNCHER_PATH="$launcher"
exec "$here/node-runtime/bin/node" "$here/bin.mjs" "$@"
\`;

`;

editFile("scripts/build-cli-archive.ts", [
  [
    "bundled node launcher",
    'const buildCliArchive = Effect.fn("buildCliArchive")(function* (input: {',
    `${nodeLauncher}const buildCliArchive = Effect.fn("buildCliArchive")(function* (input: {`,
  ],
  [
    "nodeRuntimeDir input field",
    "  readonly resourceMonitorDir: Option.Option<string>;\n  readonly notarySubmissionFile: Option.Option<string>;",
    "  readonly resourceMonitorDir: Option.Option<string>;\n  readonly nodeRuntimeDir: Option.Option<string>;\n  readonly notarySubmissionFile: Option.Option<string>;",
  ],
  [
    "read nodeRuntimeDir",
    '  const resourceMonitorDir = Option.getOrElse(input.resourceMonitorDir, () =>\n    path.join(serverDir, "dist/resource-monitor"),\n  );\n',
    '  const resourceMonitorDir = Option.getOrElse(input.resourceMonitorDir, () =>\n    path.join(serverDir, "dist/resource-monitor"),\n  );\n  const nodeRuntimeDir = Option.getOrUndefined(input.nodeRuntimeDir);\n',
  ],
  [
    "require inputs by mode",
    [
      "  yield* requireInput(",
      "    builtExecutable,",
      '    `Run \\`node apps/server/scripts/cli.ts build-exe${targetKey === hostKey ? "" : ` --target ${targetKey}`}\\` first.`,',
      "  );",
    ].join("\n"),
    [
      "  if (nodeRuntimeDir === undefined) {",
      "    yield* requireInput(",
      "      builtExecutable,",
      '      `Run \\`node apps/server/scripts/cli.ts build-exe${targetKey === hostKey ? "" : ` --target ${targetKey}`}\\` first.`,',
      "    );",
      "  } else {",
      "    yield* requireInput(",
      '      path.join(serverDir, "dist/bin.mjs"),',
      '      "Run `vp run --filter t3 build` first.",',
      "    );",
      "    yield* requireInput(",
      '      path.join(nodeRuntimeDir, "bin/node"),',
      '      "Pass an extracted nodejs.org darwin distribution containing bin/node.",',
      "    );",
      "  }",
    ].join("\n"),
  ],
  [
    "stage bundled node runtime",
    [
      '  yield* Effect.log(`[cli-archive] Staging ${stem}...`);',
      '  yield* fs.copyFile(builtExecutable, path.join(contentDir, executableName));',
      '  yield* stageWebClient(webClient, path.join(contentDir, "client"));',
    ].join("\n"),
    [
      '  yield* Effect.log(`[cli-archive] Staging ${stem}...`);',
      "  if (nodeRuntimeDir === undefined) {",
      "    yield* fs.copyFile(builtExecutable, path.join(contentDir, executableName));",
      "  } else {",
      '    const serverDist = path.join(serverDir, "dist");',
      "    for (const entry of yield* fs.readDirectory(serverDist)) {",
      '      if (entry === "client" || entry === "resource-monitor" || entry.endsWith(".map")) continue;',
      "      yield* fs.copy(path.join(serverDist, entry), path.join(contentDir, entry));",
      "    }",
      '    yield* fs.makeDirectory(path.join(contentDir, "node-runtime/bin"), { recursive: true });',
      "    yield* fs.copyFile(",
      '      path.join(nodeRuntimeDir, "bin/node"),',
      '      path.join(contentDir, "node-runtime/bin/node"),',
      "    );",
      '    yield* fs.chmod(path.join(contentDir, "node-runtime/bin/node"), 0o755);',
      "    yield* fs.writeFileString(path.join(contentDir, executableName), bundledNodeLauncher);",
      "    yield* fs.chmod(path.join(contentDir, executableName), 0o755);",
      '    yield* Effect.log("[cli-archive] Bundled the Node runtime; t3 is a launcher script.");',
      "  }",
      '  yield* stageWebClient(webClient, path.join(contentDir, "client"));',
    ].join("\n"),
  ],
  [
    "sign executable path by mode",
    "  const executablePath = path.join(contentDir, executableName);",
    "  const executablePath =\n    nodeRuntimeDir === undefined\n      ? path.join(contentDir, executableName)\n      : path.join(contentDir, \"node-runtime/bin/node\");",
  ],
  [
    "node-runtime-dir flag",
    [
      "    resourceMonitorDir: Flag.String(\"resource-monitor-dir\").pipe(",
      "      Flag.withDescription(",
      '        "Directory laid out like dist/resource-monitor (defaults to apps/server/dist/resource-monitor).",',
      "      ),",
      "      Flag.optional,",
      "    ),",
    ].join("\n"),
    [
      "    resourceMonitorDir: Flag.String(\"resource-monitor-dir\").pipe(",
      "      Flag.withDescription(",
      '        "Directory laid out like dist/resource-monitor (defaults to apps/server/dist/resource-monitor).",',
      "      ),",
      "      Flag.optional,",
      "    ),",
      "    nodeRuntimeDir: Flag.String(\"node-runtime-dir\").pipe(",
      "      Flag.withDescription(",
      '        "Package a Node-bundled archive from apps/server/dist using this extracted nodejs.org distribution (must contain bin/node) instead of a Node single-executable.",',
      "      ),",
      "      Flag.optional,",
      "    ),",
    ].join("\n"),
  ],
]);

// The Intel desktop build runs on GitHub's macos-15-intel runner, whose Xcode
// lacks the macOS 26 Speech SDK needed to compile the Apple Speech helper.
// AppleSpeech already gates the helper on Darwin 25 (macOS 26), so skip the
// helper for x64 packaging instead of failing the whole app build.
editFile("apps/desktop/scripts/build-apple-speech.mjs", [
  [
    "skip missing Xcode 26 Speech helper for x64",
    [
      "      if (required)",
      '        throw new Error("Building the Apple Speech helper requires Xcode 26 or later.", { cause });',
    ].join("\n"),
    [
      "      // The x64 build host has Xcode 15/16 without the macOS 26 Speech SDK;",
      "      // the helper is only loaded on macOS 26 anyway, so omit it on x64.",
      '      if (required && values.arch !== "x64")',
      '        throw new Error("Building the Apple Speech helper requires Xcode 26 or later.", { cause });',
    ].join("\n"),
  ],
]);

console.log("Intel macOS fork patches applied.");
