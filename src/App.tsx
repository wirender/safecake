import {
  ArrowDownToLine,
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  Copy,
  Database,
  Download,
  ExternalLink,
  Gift,
  Globe2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  Wallet,
} from "lucide-react"
import { type ReactNode, useEffect, useMemo, useState } from "react"
import { createWalletClient, custom, keccak256, toHex, type Address, type Hex } from "viem"
import { mainnet } from "viem/chains"
import {
  CHAIN_ID,
  CONTRACTS,
  EXPLORER_BASE_URL,
  SAFE_PRICE_CACHE_MS,
  SAFE_PRICE_SOURCE,
  compactAddress,
  createSafenetPublicClient,
  fetchRewardProof,
  fetchSafeUsdPrice,
  fetchValidators,
  findValidator,
  formatSafe,
  formatUsdFromSafe,
  mockSummary,
  mockValidators,
  parseSafeAmount,
  planClaimRewards,
  planClaimWithdrawal,
  planStake,
  planUnstake,
  readAccountSnapshot,
  readHealth,
  readValidatorPositions,
  readValidatorTotals,
  toSafeTransactionPayload,
  type AccountSnapshot,
  type RewardProof,
  type TxPlan,
  type TxPlanAction,
  type ValidatorInfo,
} from "./core"
import {
  createPathMap,
  navFromPath,
  readCachedSafePrice as readStoredSafePrice,
  stringifyBigInts,
  totalAmount,
  writeCachedSafePrice as writeStoredSafePrice,
  type CachedSafePriceState,
} from "./product"
import { messages, type Locale, type Messages } from "./i18n"

const views = ["overview", "validators", "withdrawals", "rewards", "safety"] as const
type View = (typeof views)[number]
type Action = TxPlanAction
type Toast = { id: number; tone: "success" | "warning" | "info"; message: string }
type Summary = {
  safeBalance: bigint
  totalStaked: bigint
  pendingWithdrawals: bigint
  claimableWithdrawals: bigint
  claimableRewards: bigint
  withdrawDelay: bigint
}

const viewLabelKeys: Record<View, keyof Messages> = {
  overview: "navOverview",
  validators: "navValidators",
  withdrawals: "navWithdrawals",
  rewards: "navRewards",
  safety: "navSafety",
}

const actionLabelKeys: Record<Action, keyof Messages> = {
  stake: "stake",
  unstake: "unstake",
  "claim-withdrawal": "claimWithdrawal",
  "claim-rewards": "claimRewards",
}

const actionIcon: Record<Action, ReactNode> = {
  stake: <Upload size={17} />,
  unstake: <ArrowDownToLine size={17} />,
  "claim-withdrawal": <Download size={17} />,
  "claim-rewards": <Gift size={17} />,
}

const navPaths = createPathMap(views)
const defaultValidator: ValidatorInfo = mockValidators[0]
const emptySummary: Summary = {
  safeBalance: 0n,
  totalStaked: 0n,
  pendingWithdrawals: 0n,
  claimableWithdrawals: 0n,
  claimableRewards: 0n,
  withdrawDelay: 0n,
}
const testMode = import.meta.env.DEV && import.meta.env.VITE_SAFECAKE_TEST_MODE === "true"
const testAddress = import.meta.env.VITE_SAFECAKE_TEST_ADDRESS as Address | undefined
const testMerkleRoot = `0x${"0".repeat(64)}` as Hex
const safePriceCacheKey = "safecake.safeUsdPrice.v1"

export function App() {
  const [locale, setLocale] = useState<Locale>(() => readLocale())
  const [view, setView] = useState<View>(() => navFromPath(window.location.pathname, views, navPaths, "overview"))
  const [account, setAccount] = useState<Address | null>(null)
  const [chainId, setChainId] = useState<number | null>(null)
  const [validators, setValidators] = useState<ValidatorInfo[]>([])
  const [selectedValidatorAddress, setSelectedValidatorAddress] = useState<Address>(defaultValidator.address)
  const [activeOnly, setActiveOnly] = useState(true)
  const [action, setAction] = useState<Action>("stake")
  const [amount, setAmount] = useState("100")
  const [snapshot, setSnapshot] = useState<AccountSnapshot | null>(null)
  const [rewardProof, setRewardProof] = useState<RewardProof | null>(null)
  const [claimableRewards, setClaimableRewards] = useState<bigint | null>(null)
  const [liveBlock, setLiveBlock] = useState<bigint | null>(null)
  const [liveMerkleRoot, setLiveMerkleRoot] = useState<string | null>(null)
  const [liveError, setLiveError] = useState("")
  const [validatorError, setValidatorError] = useState("")
  const [isReading, setIsReading] = useState(false)
  const [txPlan, setTxPlan] = useState<TxPlan | null>(null)
  const [txProgress, setTxProgress] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [safePrice, setSafePrice] = useState<CachedSafePriceState>(() => readCachedSafePrice())
  const t = messages[locale]

  const selectedValidator = useMemo(
    () => findValidator(validators, selectedValidatorAddress) ?? validators[0] ?? defaultValidator,
    [selectedValidatorAddress, validators],
  )
  const visibleValidators = useMemo(
    () => (activeOnly ? validators.filter((item) => item.status === "active") : validators),
    [activeOnly, validators],
  )
  const validatorPoolTotal = useMemo(
    () => validators.reduce((sum, item) => sum + item.totalStake, 0n),
    [validators],
  )
  const summary = useMemo(() => summarize(snapshot, claimableRewards), [claimableRewards, snapshot])
  const wrongNetwork = chainId !== null && chainId !== CHAIN_ID
  const hasLiveAccount = Boolean(account && snapshot)
  const merkleMatched =
    rewardProof && liveMerkleRoot ? rewardProof.merkleRoot.toLowerCase() === liveMerkleRoot.toLowerCase() : null
  const readiness = getReadiness({
    action,
    account,
    amount,
    chainId,
    rewardProof,
    merkleMatched,
    selectedValidator,
    snapshot,
    summary,
    t,
  })

  useEffect(() => {
    window.localStorage.setItem("safecake.locale", locale)
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en"
    document.title = t.brand
  }, [locale, t.brand])

  useEffect(() => {
    const onPopState = () => setView(navFromPath(window.location.pathname, views, navPaths, "overview"))
    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [])

  useEffect(() => {
    let cancelled = false
    const cached = readCachedSafePrice()
    if (cached.usd !== null && cached.fetchedAt && Date.now() - cached.fetchedAt < SAFE_PRICE_CACHE_MS) {
      setSafePrice(cached)
      return
    }

    fetchSafeUsdPrice()
      .then((price) => {
        if (cancelled) return
        const nextPrice = { usd: price.usd, source: price.source, fetchedAt: price.fetchedAt, stale: false, error: "" }
        writeCachedSafePrice(nextPrice)
        setSafePrice(nextPrice)
      })
      .catch((error) => {
        if (cancelled) return
        setSafePrice({
          ...cached,
          stale: cached.usd !== null,
          error: error instanceof Error ? error.message : "SAFE 价格暂不可用",
        })
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setTxPlan(null)
  }, [action, amount, selectedValidatorAddress])

  useEffect(() => {
    if (testMode) {
      setValidators(mockValidators)
      setSelectedValidatorAddress((current) => findValidator(mockValidators, current)?.address ?? mockValidators[0].address)
      return
    }

    fetchValidators()
      .then(async (items) => {
        const client = createSafenetPublicClient(import.meta.env.VITE_RPC_URL)
        const withTotals = await readValidatorTotals(client, items).catch((error) => {
          setValidatorError(error instanceof Error ? error.message : t.unavailable)
          return items
        })
        setValidators(withTotals)
        setSelectedValidatorAddress((current) => findValidator(withTotals, current)?.address ?? withTotals[0]?.address ?? current)
      })
      .catch((error) => {
        toast(error instanceof Error ? error.message : t.unavailable, "warning")
      })
  }, [t.unavailable])

  useEffect(() => {
    if (!window.ethereum) return

    window.ethereum.request({ method: "eth_chainId" })
      .then((value) => setChainId(Number.parseInt(value as string, 16)))
      .catch(() => undefined)
    window.ethereum.request({ method: "eth_accounts" })
      .then(async (accounts) => {
        const [first] = accounts as Address[]
        if (!first) return
        setAccount(first)
        await refreshLiveReads(first)
      })
      .catch(() => undefined)

    const handleAccountsChanged = (payload: unknown) => {
      const [first] = payload as Address[]
      setAccount(first ?? null)
      clearAccountState()
      if (first) void refreshLiveReads(first)
    }
    const handleChainChanged = (payload: unknown) => {
      setChainId(Number.parseInt(payload as string, 16))
      window.ethereum?.request({ method: "eth_accounts" })
        .then((accounts) => {
          const [first] = accounts as Address[]
          if (first) void refreshLiveReads(first)
        })
        .catch(() => undefined)
    }

    window.ethereum.on?.("accountsChanged", handleAccountsChanged)
    window.ethereum.on?.("chainChanged", handleChainChanged)
    return () => {
      window.ethereum?.removeListener?.("accountsChanged", handleAccountsChanged)
      window.ethereum?.removeListener?.("chainChanged", handleChainChanged)
    }
  }, [])

  function navigate(nextView: View) {
    if (nextView === "validators" && action !== "stake" && action !== "unstake") setAction("stake")
    if (nextView === "withdrawals") setAction("claim-withdrawal")
    if (nextView === "rewards") setAction("claim-rewards")
    setView(nextView)
    const nextPath = navPaths[nextView]
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, "", nextPath)
    }
  }

  function toast(message: string, tone: Toast["tone"] = "info") {
    const id = Date.now()
    setToasts((current) => [...current, { id, tone, message }])
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id))
    }, 2800)
  }

  function clearAccountState() {
    setSnapshot(null)
    setRewardProof(null)
    setClaimableRewards(null)
    setTxPlan(null)
    setTxProgress("")
    setLiveError("")
  }

  async function connectWallet() {
    if (canUseTestWallet()) {
      await connectTestWallet()
      return
    }
    if (!window.ethereum) {
      toast(t.noWallet, "warning")
      return
    }

    try {
      const accounts = (await window.ethereum.request({ method: "eth_requestAccounts" })) as Address[]
      const [first] = accounts
      if (!first) throw new Error(t.noAccounts)
      setAccount(first)
      await ensureMainnet()
      await refreshLiveReads(first)
      toast(t.walletConnected, "success")
    } catch (error) {
      toast(error instanceof Error ? error.message : t.walletConnectFailed, "warning")
    }
  }

  async function connectTestWallet() {
    if (!testAddress) {
      toast(t.testAddressMissing, "warning")
      return
    }
    setAccount(testAddress)
    setChainId(CHAIN_ID)
    await refreshLiveReads(testAddress)
    toast(t.testWalletConnected, "success")
  }

  function disconnectWallet() {
    setAccount(null)
    clearAccountState()
    toast(t.walletDisconnected, "info")
  }

  async function ensureMainnet() {
    if (canUseTestWallet()) {
      setChainId(CHAIN_ID)
      return
    }
    if (!window.ethereum) throw new Error(t.noWallet)
    const rawChainId = (await window.ethereum.request({ method: "eth_chainId" })) as string
    const currentChainId = Number.parseInt(rawChainId, 16)
    setChainId(currentChainId)
    if (currentChainId === CHAIN_ID) return
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: `0x${CHAIN_ID.toString(16)}` }],
    })
    setChainId(CHAIN_ID)
  }

  async function refreshOrConnect() {
    if (!account) {
      await connectWallet()
      return
    }
    await refreshLiveReads(account)
  }

  async function refreshLiveReads(target = account) {
    if (!target) {
      toast(t.connectFirst, "warning")
      return
    }
    setIsReading(true)
    setLiveError("")
    try {
      if (isTestAccount(target)) {
        const nextSnapshot = createTestSnapshot()
        setSnapshot(nextSnapshot)
        setLiveBlock(19_999_999n)
        setLiveMerkleRoot(testMerkleRoot)
        setValidators(mockValidators)
        setRewardProof({ cumulativeAmount: mockSummary.claimableRewards.toString(), merkleRoot: testMerkleRoot, proof: [] })
        setClaimableRewards(mockSummary.claimableRewards)
        return
      }

      const client = createSafenetPublicClient(import.meta.env.VITE_RPC_URL)
      const [nextSnapshot, health, validatorMetadata] = await Promise.all([
        readAccountSnapshot(client, target),
        readHealth(client),
        fetchValidators(),
      ])
      setSnapshot(nextSnapshot)
      setLiveBlock(health.blockNumber)
      setLiveMerkleRoot(health.merkleRoot)
      setValidators(await readValidatorPositions(client, target, validatorMetadata))

      try {
        const proof = await fetchRewardProof(target)
        setRewardProof(proof)
        const cumulativeAmount = proof ? BigInt(proof.cumulativeAmount) : 0n
        setClaimableRewards(cumulativeAmount > nextSnapshot.cumulativeClaimed ? cumulativeAmount - nextSnapshot.cumulativeClaimed : 0n)
      } catch {
        setRewardProof(null)
        setClaimableRewards(0n)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t.unavailable
      setLiveError(message)
      toast(message, "warning")
    } finally {
      setIsReading(false)
    }
  }

  function validateAction(targetAction = action): string | null {
    if (!account || !snapshot) return t.connectAndReadFirst
    if (wrongNetwork) return t.switchMainnet
    if (targetAction === "stake" || targetAction === "unstake") {
      const parsedAmount = safeParsedAmount(amount)
      if (parsedAmount === null) return t.invalidAmount
      if (selectedValidator.status !== "active") return t.inactiveValidator
      if (targetAction === "stake" && snapshot.safeBalance < parsedAmount) return t.insufficientSafe
      if (targetAction === "unstake" && selectedValidator.userStake < parsedAmount) return t.insufficientStake
    }
    if (targetAction === "claim-withdrawal" && summary.claimableWithdrawals <= 0n) return t.noClaimableWithdrawal
    if (targetAction === "claim-rewards") {
      if (!rewardProof?.proof || (claimableRewards ?? 0n) <= 0n) return t.noClaimableRewardProof
      if (merkleMatched === false) return t.merkleMismatch
    }
    return null
  }

  async function buildPlan(targetAction = action) {
    const validation = validateAction(targetAction)
    if (validation) {
      setTxPlan(null)
      toast(validation, "warning")
      return
    }
    if (!account || !snapshot) return

    try {
      let plan: TxPlan
      if (targetAction === "stake") {
        plan = planStake({
          validator: selectedValidator.address,
          amount,
          account,
          allowance: snapshot.stakingAllowance,
        })
      } else if (targetAction === "unstake") {
        plan = planUnstake({ validator: selectedValidator.address, amount, account })
      } else if (targetAction === "claim-withdrawal") {
        plan = planClaimWithdrawal(account)
      } else {
        if (!rewardProof?.proof) throw new Error(t.proofUnavailable)
        plan = planClaimRewards({
          account,
          cumulativeAmount: BigInt(rewardProof.cumulativeAmount),
          merkleRoot: rewardProof.merkleRoot,
          proof: rewardProof.proof,
        })
      }

      const simulatedPlan = await simulateTxPlan(plan)
      setTxPlan(simulatedPlan)
      toast(simulatedPlan.simulation?.status === "failed" ? simulatedPlan.simulation.message : t.planReady, simulatedPlan.simulation?.status === "failed" ? "warning" : "success")
    } catch (error) {
      toast(error instanceof Error ? error.message : t.planFailed, "warning")
    }
  }

  async function simulateTxPlan(plan: TxPlan): Promise<TxPlan> {
    if (isTestAccount(account)) {
      return {
        ...plan,
        simulation: {
          status: "passed",
          simulatedTxs: plan.txs.length,
          message: t.preflightPassedTest,
        },
      }
    }
    if (!account) return plan

    const client = createSafenetPublicClient(import.meta.env.VITE_RPC_URL)
    const txsToSimulate = plan.action === "stake" && plan.txs.length > 1 ? plan.txs.slice(0, 1) : plan.txs
    try {
      for (const tx of txsToSimulate) {
        await client.call({ account, to: tx.to, data: tx.data, value: tx.value })
      }
      return {
        ...plan,
        simulation: {
          status: txsToSimulate.length === plan.txs.length ? "passed" : "partial",
          simulatedTxs: txsToSimulate.length,
          message: txsToSimulate.length === plan.txs.length ? t.preflightPassedLive : t.preflightPartial,
        },
      }
    } catch (error) {
      return {
        ...plan,
        simulation: {
          status: "failed",
          simulatedTxs: 0,
          message: readableSimulationError(error),
        },
      }
    }
  }

  async function submitPlan() {
    if (!txPlan) return
    if (isTestAccount(account)) {
      await submitTestPlan(txPlan)
      return
    }
    if (!window.ethereum) {
      toast(t.noWallet, "warning")
      return
    }
    if (!account) {
      await connectWallet()
      return
    }

    setIsSubmitting(true)
    setTxProgress("")
    try {
      await ensureMainnet()
      const validation = validateAction(txPlan.action)
      if (validation) throw new Error(validation)
      if (!txPlan.simulation || txPlan.simulation.status === "failed") {
        throw new Error(txPlan.simulation?.message ?? t.waitingPreflight)
      }

      const walletClient = createWalletClient({ account, chain: mainnet, transport: custom(window.ethereum) })
      const publicClient = createSafenetPublicClient(import.meta.env.VITE_RPC_URL)
      for (const tx of txPlan.txs) {
        setTxProgress(`${t.readiness}: ${translateTxLabel(tx.label, t)}`)
        await publicClient.call({ account, to: tx.to, data: tx.data, value: tx.value }).catch((error) => {
          throw new Error(readableSimulationError(error))
        })
        setTxProgress(`${t.beforeSigning}: ${translateTxLabel(tx.label, t)}`)
        const hash = await walletClient.sendTransaction({ account, to: tx.to, data: tx.data, value: tx.value })
        toast(`已提交 ${compactAddress(hash, 10, 8)}`, "success")
        await publicClient.waitForTransactionReceipt({ hash })
      }
      await refreshLiveReads(account)
      setTxPlan(null)
    } catch (error) {
      toast(error instanceof Error ? error.message : t.submitFailed, "warning")
    } finally {
      setIsSubmitting(false)
      setTxProgress("")
    }
  }

  async function submitTestPlan(plan: TxPlan) {
    setIsSubmitting(true)
    setTxProgress("")
    try {
      for (const tx of plan.txs) {
        setTxProgress(`${t.beforeSigning}: ${translateTxLabel(tx.label, t)}`)
        await wait(160)
        const hash = keccak256(toHex(`${plan.action}:${tx.to}:${tx.data}:${Date.now()}`))
        toast(`${t.testTxConfirmed} ${compactAddress(hash, 10, 8)}`, "success")
        await wait(200)
      }
      applyTestPlan(plan.action)
      setTxPlan(null)
    } catch (error) {
      toast(error instanceof Error ? error.message : t.testTxFailed, "warning")
    } finally {
      setIsSubmitting(false)
      setTxProgress("")
    }
  }

  function applyTestPlan(planAction: Action) {
    const parsedAmount = safeParsedAmount(amount) ?? 0n
    setSnapshot((current) => {
      if (!current) return current
      if (planAction === "stake") {
        return {
          ...current,
          safeBalance: current.safeBalance - parsedAmount,
          totalStaked: current.totalStaked + parsedAmount,
          stakingAllowance: current.stakingAllowance > parsedAmount ? current.stakingAllowance - parsedAmount : 0n,
        }
      }
      if (planAction === "unstake") {
        const claimableAt = BigInt(Math.floor(Date.now() / 1000)) + current.withdrawDelay
        return {
          ...current,
          totalStaked: current.totalStaked - parsedAmount,
          pendingWithdrawals: [...current.pendingWithdrawals, { amount: parsedAmount, claimableAt }],
          nextClaimableWithdrawal: current.nextClaimableWithdrawal[0] > 0n ? current.nextClaimableWithdrawal : [parsedAmount, claimableAt],
        }
      }
      if (planAction === "claim-withdrawal") {
        const [claimableAmount, claimableAt] = current.nextClaimableWithdrawal
        let removed = false
        const pendingWithdrawals = current.pendingWithdrawals.filter((item) => {
          if (!removed && item.amount === claimableAmount && item.claimableAt === claimableAt) {
            removed = true
            return false
          }
          return true
        })
        const nextWithdrawal = pendingWithdrawals[0]
        return {
          ...current,
          safeBalance: current.safeBalance + claimableAmount,
          pendingWithdrawals,
          nextClaimableWithdrawal: nextWithdrawal ? [nextWithdrawal.amount, nextWithdrawal.claimableAt] : [0n, 0n],
        }
      }
      if (planAction === "claim-rewards") {
        const rewards = claimableRewards ?? 0n
        setClaimableRewards(0n)
        return {
          ...current,
          safeBalance: current.safeBalance + rewards,
          cumulativeClaimed: current.cumulativeClaimed + rewards,
        }
      }
      return current
    })

    if (planAction === "stake" || planAction === "unstake") {
      const direction = planAction === "stake" ? 1n : -1n
      setValidators((current) =>
        current.map((item) =>
          item.address.toLowerCase() === selectedValidator.address.toLowerCase()
            ? { ...item, userStake: item.userStake + direction * parsedAmount, totalStake: item.totalStake + direction * parsedAmount }
            : item,
        ),
      )
    }
  }

  function exportSafePayload() {
    if (!txPlan) {
      toast(t.noPlan, "warning")
      return
    }
    const payload = toSafeTransactionPayload(txPlan, CHAIN_ID, {
      description: "Generated by Safecake. Review every transaction before signing.",
    })
    const url = URL.createObjectURL(new Blob([stringifyBigInts(payload)], { type: "application/json" }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `safecake-safe-tx-${Date.now()}.json`
    anchor.click()
    URL.revokeObjectURL(url)
    toast(t.exported, "success")
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast(t.copied, "success")
    } catch {
      toast(t.copyBlocked, "warning")
    }
  }

  function openExplorer(address: Address) {
    window.open(`${EXPLORER_BASE_URL}/address/${address}`, "_blank", "noopener,noreferrer")
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <button className="brand-button" onClick={() => navigate("overview")} aria-label={`${t.brand} overview`}>
          <span className="brand-mark" aria-hidden="true">
            <span className="cake-logo-mark" />
          </span>
          <span>
            <strong>{t.brand}</strong>
            <small>{t.product}</small>
          </span>
        </button>

        <nav className="main-nav" aria-label="Primary navigation">
          {views.map((item) => (
            <button key={item} className={view === item ? "active" : ""} onClick={() => navigate(item)}>
              {t[viewLabelKeys[item]]}
            </button>
          ))}
        </nav>

        <div className="header-actions">
          <button className={`network-pill ${wrongNetwork ? "warning" : ""}`} onClick={() => void ensureMainnet()}>
            <Globe2 size={16} />
            {chainId === CHAIN_ID ? "Mainnet" : chainId === null ? t.networkUnchecked : t.switchMainnet}
          </button>
          <button
            className="language-toggle"
            onClick={() => setLocale(locale === "zh" ? "en" : "zh")}
            aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}
          >
            <Globe2 size={16} aria-hidden="true" />
            <span className="lang-code">{locale === "zh" ? "EN" : "中"}</span>
          </button>
          <button className="wallet-pill" onClick={account ? disconnectWallet : connectWallet}>
            <Wallet size={17} />
            {account ? compactAddress(account) : t.connectWallet}
          </button>
        </div>
      </header>

      <main className="page-shell">
        <section className="hero-panel">
          <div className="hero-copy">
            <span className="eyebrow">{t.eyebrow}</span>
            <h1>{t.heroTitle}</h1>
            <p>{hasLiveAccount ? `${t.liveDataFor} ${compactAddress(account ?? "")}` : t.heroDisconnected}</p>
          </div>
          <div className="hero-actions">
            <div className={`price-indicator ${safePrice.stale ? "stale" : ""}`}>
              <strong>{safePrice.usd === null ? t.priceUnavailable : `$${safePrice.usd.toFixed(3)}`}</strong>
              <small>{priceLabel(safePrice, t)}</small>
            </div>
            <button className="secondary-button" disabled={isReading} onClick={() => void refreshOrConnect()}>
              {isReading ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />}
              {isReading ? t.reading : account ? t.refreshData : t.readData}
            </button>
          </div>
        </section>

        {liveError && (
          <div className="notice warning">
            <CircleAlert size={18} />
            <span>{liveError}</span>
          </div>
        )}

        <MetricStrip summary={summary} live={hasLiveAccount} safePriceUsd={safePrice.usd} t={t} />

        {view === "overview" && (
          <div className="workspace-grid narrow overview-grid">
            <OverviewPanel
              account={account}
              hasLiveAccount={hasLiveAccount}
              navigate={navigate}
              selectedValidator={selectedValidator}
              summary={summary}
              t={t}
            />
            <DataPanel
              account={account}
              chainId={chainId}
              liveBlock={liveBlock}
              proofFound={Boolean(rewardProof)}
              t={t}
              validatorCount={validators.length}
            />
          </div>
        )}

        {view === "validators" && (
          <>
            <div className="workspace-grid narrow validator-action-grid">
              <section className="panel action-panel">
                <div className="panel-heading">
                  <span>{t.action}</span>
                  <strong>{t[actionLabelKeys[action === "unstake" ? "unstake" : "stake"]]}</strong>
                </div>
                <ActionTabs action={action === "unstake" ? "unstake" : "stake"} actions={["stake", "unstake"]} setAction={setAction} t={t} />
                <div className="input-grid">
                  <label>
                    <span>{t.validator}</span>
                    <select value={selectedValidator.address} onChange={(event) => setSelectedValidatorAddress(event.target.value as Address)}>
                      {validators.map((item) => (
                        <option key={item.address} value={item.address}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>{t.amount}</span>
                    <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
                  </label>
                </div>
                <SelectedValidator validator={selectedValidator} totalStaked={validatorPoolTotal} safePriceUsd={safePrice.usd} t={t} />
                <button className="primary-button wide" onClick={() => void buildPlan(action === "unstake" ? "unstake" : "stake")}>
                  {t.buildPlan}
                </button>
              </section>
              <PlanPanel
                account={account}
                action={action === "unstake" ? "unstake" : "stake"}
                copyText={copyText}
                exportSafePayload={exportSafePayload}
                isSubmitting={isSubmitting}
                selectedValidator={selectedValidator}
                submitPlan={submitPlan}
                summary={summary}
                t={t}
                txPlan={txPlan?.action === "stake" || txPlan?.action === "unstake" ? txPlan : null}
                txProgress={txProgress}
              />
            </div>
            <section className="panel table-panel">
              <div className="panel-heading inline">
                <div>
                  <span>{t.validators}</span>
                  <strong>{locale === "zh" ? `${visibleValidators.length} ${t.availableValidators}` : `${visibleValidators.length} ${t.availableValidators}`}</strong>
                </div>
                <button className={`secondary-button compact ${activeOnly ? "selected" : ""}`} onClick={() => setActiveOnly(!activeOnly)}>
                  <SlidersHorizontal size={15} />
                  {activeOnly ? t.activeOnly : t.showAll}
                </button>
              </div>
              {validatorError && <div className="notice warning compact-notice">{validatorError}</div>}
              <ValidatorTable
                accountReady={hasLiveAccount}
                onSelect={(address) => {
                  setSelectedValidatorAddress(address)
                  setAction("stake")
                }}
                openExplorer={openExplorer}
                safePriceUsd={safePrice.usd}
                t={t}
                totalStaked={validatorPoolTotal}
                validators={visibleValidators}
              />
            </section>
          </>
        )}

        {view === "withdrawals" && (
          <div className="workspace-grid narrow">
            <WithdrawalsPanel
              buildPlan={() => void buildPlan("claim-withdrawal")}
              claimable={summary.claimableWithdrawals}
              pending={snapshot?.pendingWithdrawals ?? []}
              t={t}
              withdrawDelay={summary.withdrawDelay}
            />
            <PlanPanel
              account={account}
              action="claim-withdrawal"
              copyText={copyText}
              exportSafePayload={exportSafePayload}
              isSubmitting={isSubmitting}
              selectedValidator={selectedValidator}
              submitPlan={submitPlan}
              summary={summary}
              t={t}
              txPlan={txPlan?.action === "claim-withdrawal" ? txPlan : null}
              txProgress={txProgress}
            />
          </div>
        )}

        {view === "rewards" && (
          <div className="workspace-grid narrow">
            <RewardsPanel
              buildPlan={() => void buildPlan("claim-rewards")}
              claimable={summary.claimableRewards}
              merkleMatched={merkleMatched}
              proofFound={Boolean(rewardProof)}
              t={t}
            />
            <PlanPanel
              account={account}
              action="claim-rewards"
              copyText={copyText}
              exportSafePayload={exportSafePayload}
              isSubmitting={isSubmitting}
              selectedValidator={selectedValidator}
              submitPlan={submitPlan}
              summary={summary}
              t={t}
              txPlan={txPlan?.action === "claim-rewards" ? txPlan : null}
              txProgress={txProgress}
            />
          </div>
        )}

        {view === "safety" && (
          <div className="workspace-grid narrow">
            <ProtocolPanel liveBlock={liveBlock} merkleMatched={merkleMatched} summary={summary} t={t} />
            <DataPanel
              account={account}
              chainId={chainId}
              liveBlock={liveBlock}
              proofFound={Boolean(rewardProof)}
              t={t}
              validatorCount={validators.length}
            />
          </div>
        )}
      </main>

      <ToastStack toasts={toasts} />
    </div>
  )
}

function OverviewPanel(props: {
  account: Address | null
  hasLiveAccount: boolean
  navigate: (view: View) => void
  selectedValidator: ValidatorInfo
  summary: Summary
  t: Messages
}) {
  return (
    <section className="panel overview-panel">
      <div className="panel-heading">
        <span>{props.t.overviewStatus}</span>
        <strong>{props.t.overviewStatusTitle}</strong>
      </div>
      <div className="overview-status-grid">
        <KeyValue label={props.t.account} value={props.account ? compactAddress(props.account) : props.t.noAccount} />
        <KeyValue label={props.t.validator} value={props.hasLiveAccount ? props.selectedValidator.label : props.t.notChecked} />
        <KeyValue label={props.t.totalStaked} value={props.hasLiveAccount ? `${formatSafe(props.summary.totalStaked)} SAFE` : "--"} />
        <KeyValue label={props.t.pendingWithdrawals} value={props.hasLiveAccount ? `${formatSafe(props.summary.pendingWithdrawals)} SAFE` : "--"} />
      </div>
      <div className="next-step-row">
        <span>{props.t.nextSteps}</span>
        <div>
          <button className="secondary-button compact" onClick={() => props.navigate("validators")}>{props.t.openValidators}</button>
          <button className="secondary-button compact" onClick={() => props.navigate("withdrawals")}>{props.t.openWithdrawals}</button>
          <button className="secondary-button compact" onClick={() => props.navigate("rewards")}>{props.t.openRewards}</button>
        </div>
      </div>
    </section>
  )
}

function MetricStrip(props: { summary: Summary; live: boolean; safePriceUsd: number | null; t: Messages }) {
  return (
    <section className="metric-strip">
      <MetricCard icon={<Wallet />} label={props.t.safeBalance} live={props.live} value={props.summary.safeBalance} safePriceUsd={props.safePriceUsd} t={props.t} />
      <MetricCard icon={<ShieldCheck />} label={props.t.totalStaked} live={props.live} value={props.summary.totalStaked} safePriceUsd={props.safePriceUsd} t={props.t} />
      <MetricCard icon={<ArrowDownToLine />} label={props.t.pendingWithdrawals} live={props.live} value={props.summary.pendingWithdrawals} safePriceUsd={props.safePriceUsd} t={props.t} />
      <MetricCard icon={<Gift />} label={props.t.claimableRewards} live={props.live} value={props.summary.claimableRewards} safePriceUsd={props.safePriceUsd} t={props.t} />
    </section>
  )
}

function MetricCard(props: { icon: ReactNode; label: string; live: boolean; value: bigint; safePriceUsd: number | null; t: Messages }) {
  return (
    <article className="metric-card">
      <div className="metric-icon">{props.icon}</div>
      <span>{props.label}</span>
      <strong>{props.live ? `${formatSafe(props.value)} SAFE` : "--"}</strong>
      <small>{props.live ? formatUsdFromSafe(props.value, props.safePriceUsd) : props.t.connectToShow}</small>
    </article>
  )
}

function ActionTabs(props: { action: Action; actions: readonly Action[]; setAction: (action: Action) => void; t: Messages }) {
  return (
    <div className="action-tabs" role="tablist" aria-label="Staking actions">
      {props.actions.map((item) => (
        <button key={item} className={props.action === item ? "active" : ""} onClick={() => props.setAction(item)}>
          {actionIcon[item]}
          <span>
            <strong>{props.t[actionLabelKeys[item]]}</strong>
          </span>
        </button>
      ))}
    </div>
  )
}

function SelectedValidator(props: { validator: ValidatorInfo; totalStaked: bigint; safePriceUsd: number | null; t: Messages }) {
  const share = props.totalStaked > 0n ? Number((props.validator.totalStake * 10000n) / props.totalStaked) / 100 : 0
  return (
    <div className="selected-validator">
      <div>
        <span>{props.t.currentValidator}</span>
        <strong>{props.validator.label}</strong>
        <small>{compactAddress(props.validator.address, 10, 6)}</small>
      </div>
      <div className="validator-mini-metrics">
        <span>{props.validator.participationRate}% {props.t.participation}</span>
        <span>{props.validator.commission}% {props.t.commission}</span>
        <span>{share.toFixed(2)}% {props.t.share}</span>
        <span>{formatUsdFromSafe(props.validator.userStake, props.safePriceUsd)} {props.t.yourPosition}</span>
      </div>
    </div>
  )
}

function PlanPanel(props: {
  account: Address | null
  action: Action
  copyText: (value: string) => Promise<void>
  exportSafePayload: () => void
  isSubmitting: boolean
  selectedValidator: ValidatorInfo
  submitPlan: () => void
  summary: Summary
  t: Messages
  txPlan: TxPlan | null
  txProgress: string
}) {
  const plan = props.txPlan?.action === props.action ? props.txPlan : null
  return (
    <section className="panel plan-panel">
      <div className="panel-heading">
        <span>{props.t.plan}</span>
        <strong>{plan ? translatePlanTitle(plan, props.t) : props.t[actionLabelKeys[props.action]]}</strong>
      </div>
      {!plan && (
        <div className="empty-plan">
          <Database size={24} />
          <p>{props.t.emptyPlan}</p>
        </div>
      )}
      {plan && (
        <>
          <div className={`simulation ${plan.simulation?.status ?? "pending"}`}>
            {plan.simulation?.status === "failed" ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}
            <span>{plan.simulation?.message ?? props.t.waitingPreflight}</span>
          </div>
          <TxOutcome plan={plan} selectedValidator={props.selectedValidator} summary={props.summary} t={props.t} />
          <div className="tx-list">
            {plan.txs.map((tx, index) => (
              <article className="tx-row" key={`${tx.to}-${index}`}>
                <span>#{index + 1}</span>
                <div>
                  <strong>{translateTxLabel(tx.label, props.t)}</strong>
                  <small>{compactAddress(tx.to, 10, 6)}</small>
                </div>
                <button title={props.t.copyCalldata} onClick={() => void props.copyText(tx.data)}>
                  <Copy size={15} />
                </button>
              </article>
            ))}
          </div>
          {plan.warnings.map((warning) => (
            <div className="notice warning compact-notice" key={warning}>
              {translateTxWarning(warning, props.t)}
            </div>
          ))}
          {props.txProgress && <div className="notice compact-notice">{props.txProgress}</div>}
          <div className="plan-actions">
            <button className="secondary-button" onClick={props.exportSafePayload}>
              <Download size={16} />
              {props.t.safePayload}
            </button>
            <button className="primary-button" disabled={props.isSubmitting || !props.account} onClick={() => void props.submitPlan()}>
              {props.isSubmitting ? <Loader2 className="spin" size={16} /> : <Wallet size={16} />}
              {props.isSubmitting ? props.t.submitting : props.t.signSubmit}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

function TxOutcome(props: { plan: TxPlan; selectedValidator: ValidatorInfo; summary: Summary; t: Messages }) {
  const title = props.t[actionLabelKeys[props.plan.action]]
  let detail = props.t.statusRefreshAfterTx
  if (props.plan.action === "stake") detail = `${props.t.targetValidator}: ${props.selectedValidator.label}`
  if (props.plan.action === "unstake") detail = props.t.withdrawalQueueAfterUnstake
  if (props.plan.action === "claim-withdrawal") detail = `${props.t.expectedClaim} ${formatSafe(props.summary.claimableWithdrawals)} SAFE`
  if (props.plan.action === "claim-rewards") detail = `${props.t.expectedClaim} ${formatSafe(props.summary.claimableRewards)} SAFE`
  return (
    <div className="outcome-row">
      <span>{title}</span>
      <strong>{detail}</strong>
    </div>
  )
}

function ReadinessPanel(props: { readiness: readonly { label: string; ok: boolean; value: string }[]; t: Messages }) {
  return (
    <section className="panel readiness-panel">
      <div className="panel-heading">
        <span>{props.t.readiness}</span>
        <strong>{props.t.beforeSigning}</strong>
      </div>
      <div className="check-list">
        {props.readiness.map((item) => (
          <div className="check-row" key={item.label}>
            <span className={item.ok ? "ok" : "warning"}>{item.ok ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}</span>
            <div>
              <strong>{item.label}</strong>
              <small>{item.value}</small>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function ValidatorTable(props: {
  accountReady: boolean
  onSelect: (address: Address) => void
  openExplorer: (address: Address) => void
  safePriceUsd: number | null
  t: Messages
  totalStaked: bigint
  validators: ValidatorInfo[]
}) {
  return (
    <div className="validator-table">
      {props.validators.map((item) => {
        const share = props.totalStaked > 0n ? Number((item.totalStake * 10000n) / props.totalStaked) / 100 : 0
        return (
          <article className="validator-row" key={item.address}>
            <div className="validator-name">
              <span>{item.label.slice(0, 1)}</span>
              <div>
                <strong>{item.label}</strong>
                <small>{compactAddress(item.address, 10, 6)}</small>
              </div>
            </div>
            <MetricText label={props.t.totalStake} value={props.totalStaked > 0n ? `${formatSafe(item.totalStake)} SAFE` : "--"} helper={formatUsdFromSafe(item.totalStake, props.safePriceUsd)} />
            <MetricText label={props.t.yourPosition} value={props.accountReady ? `${formatSafe(item.userStake)} SAFE` : "--"} helper={props.accountReady ? formatUsdFromSafe(item.userStake, props.safePriceUsd) : props.t.connectToShow} />
            <MetricText label={props.t.participation} value={`${item.participationRate}%`} helper={`${item.commission}% ${props.t.commission}`} />
            <MetricText label={props.t.share} value={props.totalStaked > 0n ? `${share.toFixed(2)}%` : "--"} helper={item.status === "active" ? props.t.active : props.t.inactive} />
            <div className="row-actions">
              <button title="Etherscan" onClick={() => props.openExplorer(item.address)}>
                <ExternalLink size={15} />
              </button>
              <button title={props.t.chooseStake} onClick={() => props.onSelect(item.address)}>
                <ArrowUpRight size={15} />
              </button>
            </div>
          </article>
        )
      })}
    </div>
  )
}

function MetricText(props: { label: string; value: string; helper: string }) {
  return (
    <div className="metric-text">
      <small>{props.label}</small>
      <strong>{props.value}</strong>
      <em>{props.helper}</em>
    </div>
  )
}

function WithdrawalsPanel(props: {
  buildPlan: () => void
  claimable: bigint
  pending: readonly { amount: bigint; claimableAt: bigint }[]
  t: Messages
  withdrawDelay: bigint
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <span>{props.t.withdrawals}</span>
        <strong>{formatSafe(props.claimable)} SAFE {props.t.claimable}</strong>
      </div>
      <div className="queue-list">
        {props.pending.length === 0 && <p className="muted-copy">{props.t.noWithdrawals}</p>}
        {props.pending.map((item, index) => (
          <div className="queue-row" key={`${item.amount}-${item.claimableAt}-${index}`}>
            <span>#{index + 1}</span>
            <strong>{formatSafe(item.amount)} SAFE</strong>
            <small>{formatClaimTime(item.claimableAt, props.t)}</small>
          </div>
        ))}
      </div>
      <div className="notice compact-notice">{props.t.withdrawalDelay}: {formatDelayLabel(props.withdrawDelay, props.t)}</div>
      <button className="primary-button wide" onClick={props.buildPlan}>
        {props.t.buildWithdrawalPlan}
      </button>
    </section>
  )
}

function RewardsPanel(props: {
  buildPlan: () => void
  claimable: bigint
  merkleMatched: boolean | null
  proofFound: boolean
  t: Messages
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <span>{props.t.rewards}</span>
        <strong>{formatSafe(props.claimable)} SAFE {props.t.claimable}</strong>
      </div>
      <div className="check-list roomy">
        <div className="check-row">
          <span className={props.proofFound ? "ok" : "warning"}>{props.proofFound ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}</span>
          <div>
            <strong>{props.t.rewardProof}</strong>
            <small>{props.proofFound ? props.t.accountProofLoaded : props.t.noAccountProof}</small>
          </div>
        </div>
        <div className="check-row">
          <span className={props.merkleMatched ? "ok" : "warning"}>{props.merkleMatched ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}</span>
          <div>
            <strong>Merkle root</strong>
            <small>{props.merkleMatched === null ? props.t.notChecked : props.merkleMatched ? props.t.merkleMatched : props.t.merkleMismatched}</small>
          </div>
        </div>
      </div>
      <button className="primary-button wide" onClick={props.buildPlan}>
        {props.t.buildRewardsPlan}
      </button>
    </section>
  )
}

function ProtocolPanel(props: { liveBlock: bigint | null; merkleMatched: boolean | null; summary: Summary; t: Messages }) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <span>{props.t.protocol}</span>
        <strong>{props.t.contractsStatus}</strong>
      </div>
      <div className="key-values">
        <KeyValue label="SAFE Token" value={compactAddress(CONTRACTS.safeToken, 10, 6)} />
        <KeyValue label="Staking" value={compactAddress(CONTRACTS.staking, 10, 6)} />
        <KeyValue label="Rewards" value={compactAddress(CONTRACTS.merkleDrop, 10, 6)} />
        <KeyValue label="Block" value={props.liveBlock ? props.liveBlock.toString() : "--"} />
        <KeyValue label={props.t.withdrawalDelay} value={formatDelayLabel(props.summary.withdrawDelay, props.t)} />
        <KeyValue label="Merkle" value={props.merkleMatched === null ? props.t.notChecked : props.merkleMatched ? props.t.merkleMatched : props.t.merkleMismatched} />
      </div>
    </section>
  )
}

function DataPanel(props: {
  account: Address | null
  chainId: number | null
  liveBlock: bigint | null
  proofFound: boolean
  t: Messages
  validatorCount: number
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <span>{props.t.dataHealth}</span>
        <strong>{props.t.dataSource}</strong>
      </div>
      <div className="key-values">
        <KeyValue label={props.t.account} value={props.account ? compactAddress(props.account) : props.t.noAccount} />
        <KeyValue label={props.t.network} value={props.chainId === CHAIN_ID ? "Ethereum Mainnet" : props.chainId === null ? props.t.notChecked : `Chain ${props.chainId}`} />
        <KeyValue label={props.t.latestBlock} value={props.liveBlock ? props.liveBlock.toString() : "--"} />
        <KeyValue label={props.t.validators} value={String(props.validatorCount)} />
        <KeyValue label={props.t.proof} value={props.proofFound ? props.t.loaded : props.t.missing} />
      </div>
    </section>
  )
}

function KeyValue(props: { label: string; value: string }) {
  return (
    <div className="key-value">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  )
}

function ToastStack(props: { toasts: Toast[] }) {
  return (
    <div className="toast-stack" aria-live="polite">
      {props.toasts.map((toast) => (
        <div className={`toast ${toast.tone}`} key={toast.id}>
          {toast.message}
        </div>
      ))}
    </div>
  )
}

function getReadiness(params: {
  action: Action
  account: Address | null
  amount: string
  chainId: number | null
  merkleMatched: boolean | null
  rewardProof: RewardProof | null
  selectedValidator: ValidatorInfo
  snapshot: AccountSnapshot | null
  summary: Summary
  t: Messages
}) {
  const parsedAmount = safeParsedAmount(params.amount)
  const allowanceOk = params.action !== "stake" || !params.snapshot || parsedAmount === null || params.snapshot.stakingAllowance >= parsedAmount
  return [
    {
      label: params.t.wallet,
      ok: Boolean(params.account && params.snapshot),
      value: params.account ? compactAddress(params.account) : params.t.noAccount,
    },
    {
      label: params.t.network,
      ok: params.chainId === CHAIN_ID,
      value: params.chainId === CHAIN_ID ? "Ethereum Mainnet" : params.chainId === null ? params.t.notChecked : params.t.switchMainnet,
    },
    {
      label: params.t.validator,
      ok: params.selectedValidator.status === "active",
      value: params.selectedValidator.status === "active" ? params.selectedValidator.label : params.t.unavailable,
    },
    {
      label: params.action === "stake" ? params.t.allowance : params.t.executable,
      ok: allowanceOk || params.action !== "stake",
      value: params.action === "stake" ? (allowanceOk ? params.t.sufficientOrApproval : params.t.needsApproval) : params.t.checkedByChainState,
    },
    {
      label: params.t.rewardProof,
      ok: params.action !== "claim-rewards" || Boolean(params.rewardProof?.proof && params.summary.claimableRewards > 0n && params.merkleMatched !== false),
      value: params.action === "claim-rewards" ? (params.rewardProof ? params.t.loaded : params.t.missing) : params.t.notRequired,
    },
  ] as const
}

function summarize(snapshot: AccountSnapshot | null, claimableRewards: bigint | null): Summary {
  if (!snapshot) return emptySummary
  const now = BigInt(Math.floor(Date.now() / 1000))
  const [nextAmount, nextClaimableAt] = snapshot.nextClaimableWithdrawal
  return {
    safeBalance: snapshot.safeBalance,
    totalStaked: snapshot.totalStaked,
    pendingWithdrawals: totalAmount(snapshot.pendingWithdrawals),
    claimableWithdrawals: nextAmount > 0n && nextClaimableAt <= now ? nextAmount : 0n,
    claimableRewards: claimableRewards ?? 0n,
    withdrawDelay: snapshot.withdrawDelay,
  }
}

function readCachedSafePrice(): CachedSafePriceState {
  return readStoredSafePrice(window.localStorage, safePriceCacheKey, SAFE_PRICE_SOURCE, SAFE_PRICE_CACHE_MS)
}

function writeCachedSafePrice(price: { usd: number; source: string; fetchedAt: number }) {
  writeStoredSafePrice(window.localStorage, safePriceCacheKey, price)
}

function readLocale(): Locale {
  const value = window.localStorage.getItem("safecake.locale")
  return value === "en" || value === "zh" ? value : "en"
}

function priceLabel(price: CachedSafePriceState, t: Messages) {
  if (price.usd === null) return price.error || t.safePriceUnavailable
  if (price.stale) return t.cachedPrice
  if (!price.fetchedAt) return price.source
  const minutes = Math.max(0, Math.round((Date.now() - price.fetchedAt) / 60000))
  return `${price.source} · ${minutes}m`
}

function translatePlanTitle(plan: TxPlan, t: Messages) {
  return t[actionLabelKeys[plan.action]]
}

function translateTxLabel(label: string, t: Messages) {
  const labels: Record<string, string> = {
    "Approve SAFE for staking contract": t.txApprove,
    "Stake SAFE to validator": t.txStake,
    "Initiate withdrawal from validator": t.txUnstake,
    "Claim next FIFO withdrawal": t.txClaimWithdrawal,
    "Claim Merkle rewards": t.txClaimRewards,
  }
  return labels[label] ?? label
}

function translateTxWarning(warning: string, t: Messages) {
  const warnings: Record<string, string> = {
    "This plan needs approval before staking unless your wallet supports batching.": t.warningApproval,
    "Withdrawals enter the protocol queue and become claimable after the delay.": t.warningWithdrawalQueue,
    "The staking contract claims withdrawals in FIFO order.": t.warningClaimFifo,
  }
  return warnings[warning] ?? warning
}

function safeParsedAmount(value: string): bigint | null {
  try {
    return parseSafeAmount(value)
  } catch {
    return null
  }
}

function canUseTestWallet() {
  return testMode && Boolean(testAddress)
}

function isTestAccount(address: Address | null | undefined) {
  return testMode && testAddress && address?.toLowerCase() === testAddress.toLowerCase()
}

function createTestSnapshot(): AccountSnapshot {
  const now = BigInt(Math.floor(Date.now() / 1000))
  return {
    safeBalance: mockSummary.safeBalance,
    totalStaked: mockSummary.totalStaked,
    pendingWithdrawals: [
      { amount: mockSummary.claimableWithdrawals, claimableAt: now - 3600n },
      { amount: mockSummary.pendingWithdrawals - mockSummary.claimableWithdrawals, claimableAt: now + mockSummary.withdrawDelay },
    ],
    nextClaimableWithdrawal: [mockSummary.claimableWithdrawals, now - 3600n],
    cumulativeClaimed: 0n,
    withdrawDelay: mockSummary.withdrawDelay,
    stakingAllowance: 0n,
  }
}

function formatDelayLabel(seconds: bigint, t: Messages) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return "--"
  const days = Math.floor(value / 86400)
  if (days > 0) return `${days} ${t.days}`
  const hours = Math.floor(value / 3600)
  if (hours > 0) return `${hours} ${t.hours}`
  return `${Math.max(1, Math.floor(value / 60))} ${t.minutes}`
}

function formatClaimTime(timestamp: bigint, t: Messages) {
  const value = Number(timestamp) * 1000
  if (!Number.isFinite(value) || value <= 0) return t.notChecked
  const now = Date.now()
  if (value <= now) return t.nowClaimable
  return new Date(value).toLocaleString(t.localeName === "中文" ? "zh-CN" : "en-US", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
}

function readableSimulationError(error: unknown) {
  if (error instanceof Error) {
    const shortMessage = error.message.split("\n")[0]
    return shortMessage || "链上模拟失败"
  }
  return "链上模拟失败"
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}
