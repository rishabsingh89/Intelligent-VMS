export type NfsOptions = {
  server: string;
  exportPath: string;
  version?: "4" | "3";
  nolock?: boolean;
};

const VALID_HOST = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/;
const VALID_VOLUME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;
const INVALID_EXPORT = /[\s,\x00-\x1f'"$`]/;

function shQuote(value: string) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

export function storageCommands(
  platform: "linux" | "windows",
  portable: boolean,
  kind: string,
  rawSource: string,
  nfs?: NfsOptions,
) {
  const source = rawSource.trim();
  if (!source || /[\x00-\x1f\x7f]/.test(source)) return null;
  if (platform === "linux") {
    if (kind === "nfs") {
      if (
        !nfs ||
        !VALID_HOST.test(nfs.server.trim()) ||
        !nfs.exportPath.trim().startsWith("/") ||
        INVALID_EXPORT.test(nfs.exportPath.trim()) ||
        !VALID_VOLUME.test(source)
      ) {
        return null;
      }
      const prefix = portable ? "./" : "./deployment/portable/";
      const versionFlag = nfs.version === "3" ? " --nfs-version '3'" : "";
      const lockFlag = nfs.nolock ? " --nolock" : "";
      const base = `sudo bash ${prefix}configure-nfs-storage.sh --server ${shQuote(nfs.server.trim())} --export ${shQuote(nfs.exportPath.trim())} --volume-name ${shQuote(source)}${versionFlag}${lockFlag}`;
      return { check: base + " --check-only", apply: base + " --migrate" };
    }
    if (source.includes(",") || source.includes('"') || (kind === "folder" && !source.startsWith("/"))) return null;
    const argument = shQuote(source);
    const base = `sudo bash ${portable ? "./" : "./deployment/portable/"}configure-storage.sh --${kind === "folder" ? "host-path" : "volume-name"} ${argument}`;
    return { check: base + " --check-only", apply: base + " --migrate" };
  }
  const argument = "'" + source.replaceAll("'", "''") + "'";
  const base = `${portable ? "./" : "./scripts/"}configure-storage.ps1 -${kind === "folder" ? "HostPath" : "VolumeName"} ${argument}`;
  return { check: base + " -CheckOnly", apply: base + " -DataReady" };
}

export function databaseCommands(
  portable: boolean,
  mode: "nfs" | "folder" | "external",
  opts: {
    nfsServer?: string;
    nfsExport?: string;
    nfsVersion?: "4" | "3";
    nfsNolock?: boolean;
    volumeName?: string;
    hostPath?: string;
    extHost?: string;
    extPort?: string;
    extDb?: string;
    extUser?: string;
  },
) {
  const prefix = portable ? "./" : "./deployment/portable/";
  if (mode === "nfs") {
    const server = (opts.nfsServer ?? "").trim();
    const exportPath = (opts.nfsExport ?? "").trim();
    const volume = (opts.volumeName ?? "").trim();
    if (!VALID_HOST.test(server) || !exportPath.startsWith("/") || INVALID_EXPORT.test(exportPath) || !VALID_VOLUME.test(volume)) {
      return null;
    }
    const ver = opts.nfsVersion === "3" ? " --nfs-version '3'" : "";
    const lock = opts.nfsNolock ? " --nolock" : "";
    const base = `sudo bash ${prefix}configure-db-storage.sh --nfs-server ${shQuote(server)} --nfs-export ${shQuote(exportPath)} --volume-name ${shQuote(volume)}${ver}${lock}`;
    return { check: base + " --check-only", apply: base + " --migrate" };
  }
  if (mode === "folder") {
    const folder = (opts.hostPath ?? "").trim();
    if (!folder || !folder.startsWith("/") || /[\x00-\x1f\x7f,"]/.test(folder)) return null;
    const base = `sudo bash ${prefix}configure-db-storage.sh --host-path ${shQuote(folder)}`;
    return { check: base + " --check-only", apply: base + " --migrate" };
  }
  const host = (opts.extHost ?? "").trim();
  const port = (opts.extPort ?? "5432").trim();
  const db = (opts.extDb ?? "").trim();
  const user = (opts.extUser ?? "").trim();
  const portNum = Number(port);
  if (!VALID_HOST.test(host) || host === "postgres" || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535 || !db || !user || /[\x00-\x1f\x7f'"]/.test(db + user)) {
    return null;
  }
  const base = `sudo bash ${prefix}configure-db-storage.sh --external-host ${shQuote(host)} --port ${portNum} --db ${shQuote(db)} --user ${shQuote(user)}`;
  return { check: base + " --check-only", apply: base + " --apply" };
}
