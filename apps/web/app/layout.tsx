import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { ServiceWorker } from "@/components/service-worker";
import "./globals.css";
import "./product.css";

const jakarta = Plus_Jakarta_Sans({subsets:["latin"], variable:"--font-jakarta"});
const mono = JetBrains_Mono({subsets:["latin"], variable:"--font-mono"});

const pageTitle = "SiteTwin | From field report to assigned repair";
const pageDescription = "For housing societies, apartment complexes, and campuses. Residents snap a photo of a fault. SiteTwin checks it against your building’s repair procedures and assigns the right technician.";

export const metadata: Metadata = {
  metadataBase: new URL("https://sitetwin.skfaizanuddin.dev"),
  title: pageTitle,
  description: pageDescription,
  openGraph: {
    title: pageTitle,
    description: pageDescription,
    images: [{ url: "/images/landing-work-order.png", width: 1864, height: 922, alt: "SiteTwin digital twin floorplan and checked work order" }],
  },
  twitter: {
    card: "summary_large_image",
    title: pageTitle,
    description: pageDescription,
    images: ["/images/landing-work-order.png"],
  },
  manifest: "/manifest.webmanifest",
  icons: {icon: "/icon-192.png", apple: "/icon-192.png"},
};
export const viewport: Viewport = {themeColor: "#182928", width: "device-width", initialScale: 1};

export default function RootLayout({children}: {children: ReactNode}) {
  return <html lang="en" className={`${jakarta.variable} ${mono.variable}`}><body>{children}<ServiceWorker/></body></html>;
}
