import type { MetadataRoute } from "next";

import { productConfig } from "@/config/product";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: productConfig.manifest.id,
    name: `${productConfig.name} — Hear the clues`,
    short_name: productConfig.shortName,
    description: productConfig.description,
    start_url: productConfig.manifest.startUrl,
    scope: productConfig.manifest.scope,
    display: "standalone",
    orientation: "portrait-primary",
    background_color: productConfig.manifest.backgroundColor,
    theme_color: productConfig.manifest.themeColor,
    categories: [...productConfig.manifest.categories],
    icons: [
      {
        src: "/brand/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/brand/icon-maskable.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Today’s cue",
        short_name: "Today",
        description: "Play today’s progressive music puzzle",
        url: "/play/today",
        icons: [{ src: "/brand/icon.svg", sizes: "any", type: "image/svg+xml" }],
      },
      {
        name: "Practice",
        short_name: "Practice",
        description: "Choose a practice puzzle",
        url: "/practice",
        icons: [{ src: "/brand/icon.svg", sizes: "any", type: "image/svg+xml" }],
      },
    ],
  };
}
