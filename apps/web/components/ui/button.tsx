import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { ComponentProps } from "react";
import { LoaderCircle } from "lucide-react";

export function cn(...classes: ClassValue[]) { return twMerge(clsx(classes)); }

const variants = cva("button", {variants: {variant: {
  default: "button-primary", outline: "button-outline", ghost: "button-ghost", danger: "button-danger",
}}, defaultVariants: {variant: "default"}});

export function Button({className, variant, type = "button", ...props}: ComponentProps<"button"> & VariantProps<typeof variants>) {
  return <button type={type} className={cn(variants({variant}), className)} {...props} />;
}

export function PendingLabel({label}: {label: string}) {
  return <span className="pending-label"><LoaderCircle size={16} aria-hidden="true"/>{label}</span>;
}
