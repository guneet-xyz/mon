"use client"

import type { ReactNode } from "react"

import { QueryProvider } from "./query"
import { ThemeProvider } from "./theme"

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <QueryProvider>{children}</QueryProvider>
    </ThemeProvider>
  )
}
