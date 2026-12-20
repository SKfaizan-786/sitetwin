export const repo = "https://github.com/SKfaizan-786/sitetwin";
export const apkVersion = "v1.0.1";
export const apkUrl = `${repo}/releases/download/${apkVersion}/SiteTwin.apk`;
const demoVideoId = "lBnccTgyKSw";
export const demoVideoUrl = `https://youtu.be/${demoVideoId}`;
export const demoEmbedUrl = `https://www.youtube-nocookie.com/embed/${demoVideoId}?autoplay=1&playsinline=1`;
export const liveUrl = "https://sitetwin.skfaizanuddin.dev";

export function mobileAppUrl(origin?: string) {
  if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  return liveUrl;
}
