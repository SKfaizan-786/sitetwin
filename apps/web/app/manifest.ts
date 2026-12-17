import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", name: "SiteTwin Facility Operations", short_name: "SiteTwin", start_url: "/",
    display: "standalone", background_color: "#f1f4f1", theme_color: "#182928",
    icons: [
      {src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any"},
      {src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any"},
      {src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable"},
    ],
  };
}
