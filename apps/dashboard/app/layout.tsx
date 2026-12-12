import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "WebScope AI — Website Intelligence",
  description: "Universal, evidence-first SEO intelligence for every website."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
