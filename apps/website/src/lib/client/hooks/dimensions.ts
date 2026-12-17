"use client"

import { useState } from "react"

import { useIsomorphicLayoutEffect } from "./isomorphic-layout-effect"

// Deterministic desktop default used during SSR and initial client hydration
// so server and client render the exact same initial grid before measuring the
// real viewport synchronously prior to paint.
const DEFAULT_DIMENSIONS = { width: 1440, height: 900 }

function getWindowDimensions() {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  }
}

export default function useWindowDimensions() {
  const [windowDimensions, setWindowDimensions] = useState(DEFAULT_DIMENSIONS)

  useIsomorphicLayoutEffect(() => {
    function handleResize() {
      const next = getWindowDimensions()
      setWindowDimensions((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next,
      )
    }

    handleResize()
    window.addEventListener("resize", handleResize)
    return () => window.removeEventListener("resize", handleResize)
  }, [])

  return windowDimensions
}
