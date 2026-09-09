import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible, Sora } from "next/font/google";

import { AppShell } from "@/components/layout/app-shell";
import { productConfig } from "@/config/product";

import "./globals.css";

const displayFont = Sora({
  variable: "--font-sora",
  subsets: ["latin"],
  display: "swap",
});

const uiFont = Atkinson_Hyperlegible({
  variable: "--font-atkinson",
  subsets: ["latin"],
  weight: ["400", "700"],
  style: ["normal", "italic"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"),
  title: {
    default: `${productConfig.name} — Hear the clues`,
    template: `%s · ${productConfig.name}`,
  },
  description: productConfig.description,
  applicationName: productConfig.name,
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: productConfig.shortName,
    statusBarStyle: "black-translucent",
  },
  openGraph: {
    title: productConfig.name,
    description: productConfig.description,
    type: "website",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: productConfig.manifest.themeColor,
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${displayFont.variable} ${uiFont.variable}`}
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
