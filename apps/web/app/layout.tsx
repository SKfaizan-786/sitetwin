import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { ServiceWorker } from "@/components/service-worker";
import "./globals.css";
import "./product.css";

const jakarta = Plus_Jakarta_Sans({subsets:["latin"], variable:"--font-jakarta"});
const mono = JetBrains_Mono({subsets:["latin"], variable:"--font-mono"});

export const metadata: Metadata = {
  title: "SiteTwin | Facility Operations", description: "Report facility incidents and monitor the live digital twin.",
  manifest: "/manifest.webmanifest",
  icons: {icon: "/icon-192.png", apple: "/icon-192.png"},
};
export const viewport: Viewport = {themeColor: "#182928", width: "device-width", initialScale: 1};

export default function RootLayout({children}: {children: ReactNode}) {
  return <html lang="en" className={`${jakarta.variable} ${mono.variable}`}><body>{children}<ServiceWorker/></body></html>;
}
