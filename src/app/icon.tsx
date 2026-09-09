import { ImageResponse } from "next/og";

import { SignalIconImage } from "@/components/brand/signal-icon-image";

export const size = { width: 64, height: 64 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(<SignalIconImage />, size);
}
