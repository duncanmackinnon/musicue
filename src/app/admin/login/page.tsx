import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { isAdminAuthenticated } from "@/lib/server/admin-auth";
import { AdminLogin } from "../_components/admin-login";

export const metadata: Metadata = { title: "Sign in" };

export default async function AdminLoginPage() {
  if (await isAdminAuthenticated()) redirect("/admin");
  return (
    <Suspense fallback={<main className="grid min-h-dvh place-items-center bg-[#080d0c] text-[#a9b3b0]">Opening sign in…</main>}>
      <AdminLogin />
    </Suspense>
  );
}
