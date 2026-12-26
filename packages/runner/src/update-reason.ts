import type { ProgramUpdateReasonCode, ProgramUpdateText } from "@super-agent2/protocol";
import { RestoreFailed, shortError } from "./program-restore.js";

type Values = Readonly<Record<string, string>>;

const english: Record<ProgramUpdateReasonCode, (values: Values) => string> = {
  android: () => "Android runners do not update programs; update them in Termux",
  unrecognised: ({ path }) => `Unrecognised installation channel at ${path}; no verified safe updater`,
  unrecognisedHarness: ({ path }) => `Unrecognised installation channel at ${path}; if bundled with DeepSeek Harness Desktop, update through the desktop application`,
  noInstalledVersion: () => "The installed version could not be read",
  noRoute: () => "No verified update route for this installation",
  noVersion: () => "The update source did not name a version",
  checkFailed: ({ detail }) => `Could not check for an update: ${detail}`,
  previousKept: ({ detail }) => `${detail}; the previous version was kept`,
  didNotQuit: ({ name }) => `${name} did not quit and was left running`,
  selfUpdating: ({ name }) => `${name} updates itself; open it on this machine so that its own updater runs`,
  storeUnconfirmed: () => "No confirmed Microsoft Store product for this ChatGPT package; open the Store's library on this machine to update it now",
  machineWide: ({ name }) => `${name} is installed for all users, so updating it needs administrator rights; update it on this machine`,
  unknownHarness: () => "Unrecognised DeepSeek Harness build; update it from its own source",
  unknownHarnessFrom: ({ publisher }) => `Unrecognised DeepSeek Harness build from ${publisher}; update it from its own source`,
  foreignFeed: () => "Its update source is not the project's own GitHub releases; update it from its own source",
  notReplaceable: ({ path }) => `The current user cannot replace ${path} in its Applications folder`,
  wrongTeam: ({ team, id, found }) => `Expected Apple team ${team} for ${id}, found ${found}`,
  noTeam: ({ team, id }) => `Expected Apple team ${team} for ${id}, found no team`,
  noArchitecture: ({ arch, id }) => `No verified ${arch} archive for ${id}`,
  antigravityFeed: () => "The installed Antigravity update feed does not match Google's manifest",
  harnessFeed: ({ arch }) => `Expected DeepSeek's stable mac-${arch} feed in app-update.yml`,
  noAppVersion: () => "The installed app version cannot be read",
  claudeNeedsAdmin: () => "Windows needs administrator rights to update the system service in Claude's package (0x80073D28); open Claude on this machine so that its own updater runs",
  needsAdmin: () => "The update needs administrator rights; update it on this machine",
  downloadHttp: ({ status }) => `Download failed (HTTP ${status})`,
  checksum: () => "The download does not match its published checksum",
  restoreFailed: ({ detail, backup }) => `${detail}; the previous version could not be restored and is kept at ${backup}`,
  interrupted: () => "An earlier update did not finish",
  noReportedVersion: () => "The updated program did not report a version",
  backupInUse: ({ path }) => `The backup of an earlier update at ${path} is still in use`,
  notMovedAside: ({ detail }) => `The installed package could not be moved aside and was not changed: ${detail}`,
  notOneApp: () => "Expected one application in the download",
  differentApp: () => "The download is a different app",
  unadvertisedVersion: () => "The download is not the advertised version",
  publisherChanged: () => "The installed app's publisher changed",
  downloadSigner: () => "The download is not signed by the installed app's publisher",
  appChanged: () => "The installed app changed during the download",
  unreadableApp: () => "The new app cannot be read",
  noFeedRelease: () => "No release was found in the update feed",
  unknownTeam: ({ name }) => `${name} is not signed by a known team, so it is not replaced`,
  signedBy: ({ after, before }) => `The new version is signed by ${after} instead of ${before}`,
  signedByNobody: ({ before }) => `The new version is signed by nobody instead of ${before}`,
  unsigned: ({ name }) => `${name} is not signed by its publisher, so it is not replaced`,
  feedHttp: ({ status }) => `The update feed answered HTTP ${status}`,
  installerSigner: () => "The installer is not signed by the installed app's publisher",
  brokenInstall: () => "The installer did not leave a working app",
  appGone: ({ name }) => `${name} is no longer installed`,
  stillVersion: ({ name, version }) => `${name} is still version ${version} after the update`,
  otherPublisher: ({ name }) => `The new version of ${name} has a different publisher`,
  windowsStatus: ({ name, status }) => `Windows reports the new version of ${name} as ${status}`,
  storeSilent: () => "The Microsoft Store did not answer",
  storeFailed: ({ detail }) => `The Microsoft Store failed: ${detail}`,
  storeStopped: ({ detail }) => `The Microsoft Store stopped the update (${detail})`,
  storeNotOffered: () => "The Microsoft Store no longer offers an update",
  claudeFeedHttp: ({ status }) => `Claude's release feed answered HTTP ${status}`,
  claudeFeedPackage: () => "Claude's release feed did not name a package from downloads.claude.ai",
  unreadableDownload: () => "The download cannot be read",
  invalidSignature: ({ status }) => `The download's signature is not valid (${status})`,
  differentPackage: () => "The download is a different package",
  notNewer: ({ version, current }) => `The download is version ${version}, not newer than ${current}`,
  installSilent: () => "Windows did not report the result of the installation",
  installRefused: ({ detail }) => `Windows did not install the package: ${detail}`,
  unknownError: () => "unknown error",
  noArchive: ({ arch, route }) => `No matching ${arch} ZIP in the ${route} feed`,
  badVendorVersion: ({ version }) => `vendor updater returned an invalid or older version: ${version}`,
};

export interface Explanation {
  readonly reason: string;
  readonly reasonParts?: ProgramUpdateText[];
}

const cut = (value: string, length: number) => value.length > length ? `${value.slice(0, length - 1)}…` : value;

export class UpdateError extends Error {
  readonly parts: ProgramUpdateText[];

  constructor(code: ProgramUpdateReasonCode, values: Values = {}, cause?: unknown) {
    const short = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, cut(value, 300)]));
    const detail = cause === undefined ? undefined : cause instanceof UpdateError ? cause.message : shortError(cause);
    super(english[code](detail === undefined ? short : { ...short, detail }));
    this.parts = [{ code, ...(Object.keys(short).length === 0 ? {} : { values: short }) }, ...(cause === undefined ? [] : partsOf(cause))];
  }
}

function partsOf(error: unknown): ProgramUpdateText[] {
  return error instanceof UpdateError ? error.parts : [{ raw: shortError(error) }];
}

export function explain(code: ProgramUpdateReasonCode, values: Values = {}, cause?: unknown): Explanation {
  const error = new UpdateError(code, values, cause);
  return { reason: cut(error.message, 500), reasonParts: error.parts };
}

export function explainFailure(error: unknown): Explanation {
  return error instanceof RestoreFailed
    ? explain("restoreFailed", { backup: error.kept }, error.original)
    : explain("previousKept", {}, error);
}
