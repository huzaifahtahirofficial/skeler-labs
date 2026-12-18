export const NORTHFLANK_LAB_TTL_MS = 35 * 60 * 1000;

export interface Stats {
  total: number;
  downloads: number;
  hosted: number;
  challenges: number;
  pointsAvailable: number;
}

export interface DownloadInfo {
  format: string;
  sizeMb: number;
  sha256?: string;
  url?: string;
  placeholder: boolean;
}

export interface HostedInfo {
  url: string;
  provider: string;
}

export interface ChallengeInfo {
  hasFlag: boolean;
  hints: number;
}

export interface Plan {
  slug: string;
  name: string;
  tagline: string;
  pricePkr: number;
  periodDays: number;
  features: string[];
  paymentTill?: string;
  paymentQr?: string;
  paymentNote?: string;
  isActive: boolean;
}

export interface LabAccess {
  state: string;
  tier: string;
  opensAt?: Date;
}

export interface Hint {
  position: number;
  body: string;
}

export interface TrackRef {
  slug: string;
  title: string;
}

export interface Lab {
  id?: string;
  slug: string;
  title: string;
  tagline: string;
  description?: string;
  narrative?: string;
  objective?: string;
  thumbnail?: string;
  labType: string;
  difficulty: string;
  os: string;
  category: string;
  points: number;
  rating: number;
  ratingCount: number;
  myRating?: number;
  solves: number;
  likes: number;
  badge?: string;
  releaseDate: string;
  releaseAt: Date;
  month: string;
  monthLabel: string;
  dropWeek: number;
  featured: boolean;
  isDemo: boolean;
  publicOpen: boolean;
  solved: boolean;
  userSolved: boolean;
  rootSolved: boolean;
  flagMode: string;
  flagsReady: boolean;
  runnable?: boolean;
  accessTier: string;
  access?: LabAccess;
  download?: DownloadInfo;
  hosted?: HostedInfo;
  challenge?: ChallengeInfo;
  hints?: Hint[];
  tracks?: TrackRef[];

  // Internal fields; stripped by the JSON serializer (prefix "_").
  _dlUrl: string;
  _dlFormat: string;
  _dlSizeMb: number;
  _dlSha: string;
  _dlKey: string;
  _hostedUrl: string;
  _hostedProvider: string;
  _runtimeImage: string;
  _hintCount: number;
  _hasFlag: boolean;
  _flagsReady: boolean;
}

const WEEKLY_DROP_WEEKDAY = 1; // Monday

export function publiclyOpen(lab: Pick<Lab, "accessTier" | "publicOpen" | "releaseAt"> & Partial<Lab>, now: Date): boolean {
  if (lab.accessTier === "premium") return false;
  if (lab.publicOpen) return true;
  if (!lab.releaseAt || isNaN(lab.releaseAt.getTime())) return true;
  return now.getTime() >= freeOpensAt(lab).getTime();
}

export function freeOpensAt(lab: Pick<Lab, "releaseAt">): Date {
  const at = new Date(lab.releaseAt.getTime());
  at.setUTCDate(at.getUTCDate() + 7);
  const delta = (WEEKLY_DROP_WEEKDAY - at.getUTCDay() + 7) % 7;
  at.setUTCDate(at.getUTCDate() + delta);
  return at;
}

export function applyAccess(lab: Lab, now: Date, plan: string, admin: boolean): void {
  let tier = lab.accessTier;
  if (tier !== "premium") tier = "free";
  const paid = admin || plan === "premium";

  const release = lab.releaseAt;
  const hasRelease = release && !isNaN(release.getTime());
  let state = "open";
  let opensAt: Date | undefined;

  if (tier === "premium" && !paid) {
    state = "locked";
  } else if (publiclyOpen(lab, now)) {
    state = "open";
  } else if (!admin && hasRelease && now.getTime() < release.getTime()) {
    state = "scheduled";
    opensAt = release;
  } else if (tier === "free" && !paid && hasRelease) {
    const publicAt = freeOpensAt(lab);
    if (now.getTime() < publicAt.getTime()) {
      state = "early";
      opensAt = publicAt;
    }
  }

  lab.access = { state, tier, opensAt };
  if (state === "open") return;
  lab.hints = undefined;
  if (lab.download) lab.download.url = "";
  if (lab.hosted) lab.hosted.url = "";
}

export function storedDownloadKey(lab: Lab): string {
  return lab._dlKey;
}

export function runtimeImage(lab: Lab): string {
  return lab._runtimeImage;
}

export function runsOnFly(lab: Lab): boolean {
  return lab._runtimeImage !== "" || lab._hostedProvider === "fly";
}

export function supportsSessions(lab: Lab): boolean {
  return (
    lab._runtimeImage !== "" ||
    lab._hostedProvider === "fly" ||
    lab._hostedProvider === "northflank"
  );
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function isoWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

export function deriveLab(lab: Lab): void {
  const utc = lab.releaseAt ?? new Date(0);
  const year = utc.getUTCFullYear();
  const month = utc.getUTCMonth() + 1;
  lab.month = `${year}-${String(month).padStart(2, "0")}`;
  lab.monthLabel = `${MONTH_NAMES[utc.getUTCMonth()]} ${year}`;
  lab.dropWeek = isoWeek(utc);
  lab.flagMode = "dual";
  lab.flagsReady = lab._flagsReady;
  lab.runnable = supportsSessions(lab);
  switch (lab.labType) {
    case "download":
      lab.download = {
        format: lab._dlFormat,
        sizeMb: lab._dlSizeMb,
        sha256: lab._dlSha,
        url: lab._dlUrl,
        placeholder:
          (lab._dlUrl === "" && lab._dlKey === "") || lab._dlUrl.startsWith("demo:"),
      };
      break;
    case "hosted":
      lab.hosted = { url: lab._hostedUrl, provider: lab._hostedProvider };
      break;
    case "challenge":
      lab.flagMode = "single";
      lab.flagsReady = lab._hasFlag;
      lab.challenge = { hasFlag: lab._hasFlag, hints: lab._hintCount };
      break;
  }
}

export interface User {
  id: string;
  email: string;
  handle: string;
  role: string;
  status: string;
  clientId: string;
  plan: string;
  planExpiresAt?: Date;
  planTier: string;
  paymentStatus: string;
  subscriptionEndsAt?: Date;
  phoneNumber?: string;
  phoneVerified: boolean;
  avatarId?: string;
  avatarName?: string;
  avatarUrl?: string;
  lastLoginAt?: Date;
  emailVerifiedAt?: Date;
  createdAt: Date;
}

export function userPremium(u: User | null | undefined, now: Date): boolean {
  if (!u) return false;
  if (u.planTier === "pro" || u.planTier === "squad") {
    if (!u.subscriptionEndsAt || u.subscriptionEndsAt.getTime() > now.getTime()) return true;
  }
  if (u.plan !== "premium") return false;
  return !u.planExpiresAt || u.planExpiresAt.getTime() > now.getTime();
}

export function userTier(u: User, now: Date): string {
  if (!userPremium(u, now)) return "free";
  if (u.planTier === "squad") return "squad";
  return "pro";
}

export interface AdminUser extends User {
  xp: number;
  solves: number;
  sessions: number;
  invites: number;
}

export interface TrackLab {
  slug: string;
  title: string;
  difficulty: string;
  labType: string;
  points: number;
  solved: boolean;
}

export interface Track {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  difficulty: string;
  image: string;
  icon: string;
  accent: string;
  labCount: number;
  solvedCount: number;
  likes: number;
  liked: boolean;
  enrolled: boolean;
  labs: TrackLab[];
}

export interface LabPathLab {
  slug: string;
  title: string;
  difficulty: string;
  category: string;
  labType: string;
  points: number;
  solved: boolean;
}

export interface LabPath {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  difficulty: string;
  image: string;
  icon: string;
  accent: string;
  labCount: number;
  solvedCount: number;
  likes: number;
  liked: boolean;
  enrolled: boolean;
  labs: LabPathLab[];
}

export interface AdminCollection {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  description: string;
  difficulty: string;
  image: string;
  icon: string;
  accent: string;
  sortOrder: number;
  labIds: string[];
  labCount: number;
}

export interface AdminCollectionInput {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  difficulty: string;
  image: string;
  icon: string;
  accent: string;
  sortOrder: number;
  labIds: string[];
}

export interface RecommendedSlide {
  id: string;
  position: number;
  labSlug: string;
  eyebrow: string;
  title: string;
  body: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecommendedSlideInput {
  position?: number;
  labSlug: string;
  eyebrow: string;
  title: string;
  body: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  isActive: boolean;
}

export interface Organization {
  id: string;
  slug: string;
  name: string;
  kind: string;
  country: string;
  websiteUrl?: string;
  logoUrl?: string;
  about?: string;
  seats: number;
  seatPricePkr: number;
  seatPeriodDays: number;
  billingEmail?: string;
  isPublic: boolean;
  isActive: boolean;
  domains: string[];
  members: number;
  respects: number;
  createdAt: Date;
}

export interface OrganizationInput {
  slug: string;
  name: string;
  kind: string;
  country: string;
  websiteUrl: string;
  logoUrl: string;
  about: string;
  seats: number;
  seatPricePkr: number;
  seatPeriodDays: number;
  billingEmail: string;
  isPublic: boolean;
  isActive: boolean;
  domains: string[];
}

export interface University {
  slug: string;
  name: string;
  kind: string;
  country: string;
  websiteUrl?: string;
  logoUrl?: string;
  about?: string;
  members: number;
  respects: number;
}

export interface OrganizationApplication {
  id: string;
  name: string;
  kind: string;
  country: string;
  domain: string;
  contactName: string;
  contactEmail: string;
  seats: number;
  message: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationApplicationInput {
  name: string;
  kind: string;
  country: string;
  domain: string;
  contactName: string;
  contactEmail: string;
  seats: number;
  message: string;
}

export interface ProfileOrganization {
  slug: string;
  name: string;
  kind: string;
}

export interface Solve {
  slug: string;
  title: string;
  labType: string;
  thumbnail?: string;
  points: number;
  solvedAt: Date;
}

export interface AvatarOption {
  id: string;
  slug: string;
  name: string;
  imageUrl: string;
  sortOrder: number;
  isActive: boolean;
  usage: number;
}

export interface AvatarInput {
  slug: string;
  name: string;
  imageUrl: string;
  sortOrder: number;
  isActive: boolean;
}

export interface Profile {
  clientId: string;
  handle: string;
  avatarId?: string;
  avatarName?: string;
  avatarUrl?: string;
  xp: number;
  level: number;
  rank: string;
  rankGrade: string;
  rankLabel: string;
  rankIcon?: string;
  rankPosition?: number;
  xpIntoLevel: number;
  xpForNext: number;
  levelStart: number;
  levelEnd: number;
  solves: number;
  inviteCode?: string;
  invites: number;
  streakWeeks: number;
  downloads: number;
  hosted: number;
  challenge: number;
  solvedLabs: Solve[];
  organization?: ProfileOrganization;
}

export interface PublicProfile {
  handle: string;
  avatarName?: string;
  avatarUrl?: string;
  xp: number;
  level: number;
  rank: string;
  rankGrade: string;
  rankLabel: string;
  rankIcon?: string;
  rankPosition?: number;
  xpIntoLevel: number;
  xpForNext: number;
  levelStart: number;
  levelEnd: number;
  solves: number;
  streakWeeks: number;
  downloads: number;
  hosted: number;
  challenge: number;
  memberSince: Date;
  solvedLabs: Solve[];
  organization?: ProfileOrganization;
}

export interface LeaderRow {
  rank: number;
  handle: string;
  country: string;
  xp: number;
  level: number;
  rankName: string;
  rankGrade: string;
  rankLabel: string;
  rankIcon?: string;
  you: boolean;
}

export interface LeaderYou {
  handle: string;
  xp: number;
  rank: number;
  level: number;
  rankName: string;
  rankGrade: string;
  rankLabel: string;
  rankIcon?: string;
}

export interface Leaderboard {
  leaders: LeaderRow[];
  you?: LeaderYou;
}

export interface SubmitResult {
  correct: boolean;
  stage?: string;
  completed: boolean;
  already?: boolean;
  pointsAwarded: number;
  xp: number;
}

export interface AdminLab {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  description: string;
  narrative: string;
  objective: string;
  thumbnail: string;
  labType: string;
  difficulty: string;
  os: string;
  category: string;
  points: number;
  rating: number;
  badge: string;
  releaseDate: string;
  releaseAt: Date;
  accessTier: string;
  featured: boolean;
  isDemo: boolean;
  isActive: boolean;
  publicOpen: boolean;
  downloadUrl: string;
  downloadFormat: string;
  downloadSizeMb: number;
  downloadSha256: string;
  downloadKey: string;
  hostedUrl: string;
  hostedProvider: string;
  flagSet: boolean;
  userFlagSet: boolean;
  rootFlagSet: boolean;
  hints: string[];
  tracks: string[];
  solves: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminTrack {
  id: string;
  slug: string;
  title: string;
  labCount: number;
}

export interface AdminOverview {
  total: number;
  active: number;
  drafts: number;
  challenges: number;
  solves: number;
  pointsAvailable: number;
}

export interface AdminLabInput {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  narrative: string;
  objective: string;
  thumbnail: string;
  labType: string;
  difficulty: string;
  os: string;
  category: string;
  points: number;
  rating: number;
  badge: string;
  releaseDate: string;
  releaseAt: Date;
  accessTier: string;
  featured: boolean;
  isActive: boolean;
  isDemo: boolean;
  publicOpen: boolean;
  downloadUrl: string;
  downloadFormat: string;
  downloadSizeMb: number;
  downloadSha256: string;
  downloadKey: string;
  hostedUrl: string;
  hostedProvider: string;
  flagHash: string;
  userFlagHash: string;
  rootFlagHash: string;
  hints: string[];
  tracks: string[];
}
