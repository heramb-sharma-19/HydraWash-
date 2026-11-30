// ─────────────────────────────────────────────────────────────────────────────
// src/App.jsx – Root component wired cleanly to live Express + MySQL APIs
// ─────────────────────────────────────────────────────────────────────────────
import { useMemo } from 'react'
import { useAPI } from './hooks/useAPI'
import { fetchStats } from './api/services'
import HeroFactory from './sections/HeroFactory'

export default function App() {
  const fetchStatsMemo = useMemo(() => fetchStats, [])

  const { data: stats, refetch: refetchStats } = useAPI(fetchStatsMemo, null)

  return (
    <div className="relative min-h-screen bg-hero text-hero-foreground">
      <HeroFactory stats={stats} onRefreshStats={refetchStats} />
    </div>
  )
}
