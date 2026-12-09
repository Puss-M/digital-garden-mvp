import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Swift Ideas",
  description: "Digital Garden for Team Ideas",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body
        className="antialiased bg-white text-gray-900"
      >
        {children}
      </body>
    </html>
  );
}