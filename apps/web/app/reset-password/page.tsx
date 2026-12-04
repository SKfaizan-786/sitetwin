import type { Metadata } from "next";
import { PasswordRecovery } from "@/components/password-recovery";

export const metadata: Metadata = {referrer: "no-referrer", robots: {index: false, follow: false}};

export default async function ResetPassword({searchParams}: {searchParams: Promise<{token?: string | string[]}>}) {
  const {token} = await searchParams;
  return <PasswordRecovery resetToken={typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : ""}/>;
}
