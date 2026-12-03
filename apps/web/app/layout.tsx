import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Promptwerk · Struktur mit Substanz",
  description:
    "Local-first Prompt Engineering, bewusste KI-Ausführung und reproduzierbare A/B-Experimente",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="de">
      <body>{children}</body>
    </html>
  );
}
