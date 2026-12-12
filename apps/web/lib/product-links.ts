export const repo = "https://github.com/SKfaizan-786/sitetwin";
export const apkUrl = repo + "/releases/download/v1.0.0/SiteTwin.apk";
export const liveUrl = "https://sitetwin.skfaizanuddin.dev";

export function mobileAppUrl(origin?: string) {
  if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  return liveUrl;
}
