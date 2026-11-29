import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "SiteTwin | Facility Operations", description: "Report facility incidents and monitor the live digital twin.",
  manifest: "/manifest.webmanifest",
  icons: {icon: "/icon-192.png", apple: "/icon-192.png"},
};
export const viewport: Viewport = {themeColor: "#182928", width: "device-width", initialScale: 1};

export default function RootLayout({children}: {children: ReactNode}) {
  return <html lang="en"><body>{children}</body></html>;
}
