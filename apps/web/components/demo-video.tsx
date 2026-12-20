"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { demoEmbedUrl, demoVideoUrl } from "@/lib/product-links";

export function DemoVideo({className, children}: {className: string; children: ReactNode}) {
  const [open, setOpen] = useState(false);

  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild>
      <a className={className} href={demoVideoUrl} onClick={event => {
        event.preventDefault();
        setOpen(true);
      }}>
        {children}
      </a>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="sheet-overlay"/>
      <Dialog.Content className="hero-video-dialog" aria-describedby={undefined}>
        <header className="row">
          <Dialog.Title>SiteTwin demo</Dialog.Title>
          <Dialog.Close className="dialog-close" aria-label="Close demo">
            <X size={20} aria-hidden="true"/>
          </Dialog.Close>
        </header>
        <div className="demo-player">
          <iframe title="SiteTwin 5-minute demo" src={demoEmbedUrl}
            allow="autoplay; fullscreen; picture-in-picture" allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"/>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
