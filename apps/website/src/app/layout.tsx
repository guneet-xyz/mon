import "@/styles/globals.css"

import { GeistSans } from "geist/font/sans"
import { type Metadata } from "next"
import localFont from "next/font/local"

import { Providers } from "./_components/providers"

export const metadata: Metadata = {
  title: "mon",
  description: "straight to the point serivce monitoring",
}

const clash = localFont({
  src: "../fonts/ClashDisplay-Variable.woff2",
  variable: "--font-clash-display",
})

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${clash.variable}`}
    >
      <body>
        <Providers>
          <div className="bg-emerald-500 dark:bg-emerald-800/10">
            {children}
          </div>
        </Providers>
      </body>
    </html>
  )
}
