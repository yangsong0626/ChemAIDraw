import type { Metadata } from "next";
import "ketcher-react/dist/index.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChemAIDraw",
  description: "AI-native molecule sketching for medicinal chemists",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
