import { ImageResponse } from "next/og";

import { SignalIconImage } from "@/components/brand/signal-icon-image";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<SignalIconImage inset={18} />, size);
}
