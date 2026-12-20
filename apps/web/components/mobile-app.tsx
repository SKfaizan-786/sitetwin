"use client";

import { apkUrl, apkVersion, mobileAppUrl } from "@/lib/product-links";
import * as Dialog from "@radix-ui/react-dialog";
import { Smartphone, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";

export function MobileApp({ sidebar = false, className }: { sidebar?: boolean; className?: string }) {
  const [origin, setOrigin] = useState("");

  return <Dialog.Root open={Boolean(origin)} onOpenChange={(open) => setOrigin(open ? mobileAppUrl(window.location.origin) : "")}>
    <Dialog.Trigger className={sidebar ? "mobile-app-trigger" : className}>
      {sidebar && <Smartphone size={16} aria-hidden="true"/>}
      {sidebar ? "Mobile app" : "Open on mobile"}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="sheet-overlay"/>
      <Dialog.Content className="mobile-app-dialog panel">
        <div className="mobile-app-header">
          <Dialog.Title>Open on Mobile (PWA)</Dialog.Title>
          <Dialog.Close className="dialog-close" aria-label="Close"><X size={18} aria-hidden="true"/></Dialog.Close>
        </div>
        <Dialog.Description className="muted">Scan with your phone’s camera to open SiteTwin.</Dialog.Description>
        <QRCodeSVG value={origin} size={192} level="M" marginSize={4} shapeRendering="crispEdges"
          role="img" title="QR code for this SiteTwin site"/>
        <a className="mobile-app-url" href={origin}>{origin}</a>
        <a className="button button-primary" href={apkUrl}>Download Android APK ({apkVersion})</a>
        <ul className="mobile-app-instructions">
          <li><strong>Android Chrome</strong> · Menu → <b>Add to Home screen</b> (or Install app).</li>
          <li><strong>iOS Safari</strong> · Share → <b>Add to Home Screen</b>.</li>
        </ul>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
