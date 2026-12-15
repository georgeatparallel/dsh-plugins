import type { Context } from '@deepseek-ai/cordis'
import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import { useSyncExternalStore } from 'react'
import { copyLocale, type CopyLocale, type UiTextKey } from './ui-copy.ts'
import {
  CONTINUE_GHOST_ID,
  PLUGIN_NAME,
  CONTINUE_GHOST_SLOT,
  DELETE_DIALOG_ID,
  TEMP_WORKSPACE_CHANNEL,
  USER_ACTIONS_ID,
  USER_ACTIONS_SLOT,
  WELCOME_BACK_CARD_ID,
  TURN_TAIL_SLOT,
  SESSION_SETTINGS_ITEMS,
} from './contracts.ts'
import { installContextMenuForwarding } from './context-menu.ts'
import { CreateNoticeDialog, DeleteChatDialog } from './free-panel.tsx'
import { installTemporaryWorkspacePicker, TemporaryWorkspaceNotice, type PickerRegistry } from './temporary-picker.tsx'
import { bindTemporaryWorkspaceHost, createTemporaryWorkspaceModel } from './temporary-workspace.ts'
import { bindHost, createFreeChatModel, createRetryModel, type FreeChatModel, type RetryModel } from './session-actions.ts'
import { bindPresenceHost, createContinueModel, createPresenceConfigModel, createWelcomeBackModel } from './presence-model.ts'
import { AutoContinueOption } from './auto-continue-option.tsx'
import { modelSettingsChangesIdentity } from '@klarkxy/dsh-plugin-kit/contracts'
import { installClientPluginLogger } from '@klarkxy/dsh-plugin-kit/client-logger'
import { registerSessionSettingsItem } from '@klarkxy/dsh-plugin-kit/client-utils'
import { registerAuxiliaryModelSettings } from '@klarkxy/dsh-plugin-kit/auxiliary-model-client'
import { createModelSettingsSubscriber, mountModelSettingsChanges } from '@klarkxy/dsh-plugin-kit/model-settings-client'
import { modelCatalogInject, type ModelCatalogClient, readModelCatalog } from '@klarkxy/dsh-model-route'
import type { RenderFactorySlot } from '@klarkxy/dsh-plugin-kit/model-picker'
import {
  ContinueGhost,
  createContinuePlaceholderBridge,
  WelcomeBackCard,
  type PlaceholderSlotRegistry,
  type WelcomeBackTurn,
} from './presence-panel.tsx'
import {
  AgentActionsSettings,
  AutoContinueSettings,
  ComposerSettings,
  HandoffSettings,
  ReturnSettings,
  SessionSettingsDetails,
} from './settings-panel.tsx'
import { freeChatCss } from './styles.ts'
import { UserMessageActions } from './user-actions.tsx'
import { UserNodeWithEdit } from './user-node.tsx'
import { bindEditHost } from './edit-host.ts'
import { bindRetryHost, retryCommitAndOpen } from './retry-host.ts'
import { uiText } from './ui-copy.ts'

export const name = 'dsh-session-manager-client'
export const inject = modelCatalogInject('slots', 'locale', 'sessions', 'uiWorkspace', 'connection', 'workspaces', 'layout', 'conversation')

interface LocaleService {
  getSnapshot(): { active: string }
  subscribe(listener: () => void): () => void
  register?(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): (() => void) | void
}

interface MenuProps {
  sessionId: string
  useMenuOpenState: () => [boolean, (open: boolean) => void]
}

interface SlotRegistry {
  inject(key: string, callback: () => (() => void) | void): () => void
  register(spec: Record<string, unknown>, render: (props: never) => unknown): () => void
}

type Client = Context & {
  slots: SlotRegistry
  locale?: LocaleService
  sessions?: Parameters<typeof bindHost>[0]['sessions']
  uiWorkspace?: Parameters<typeof bindHost>[0]['uiWorkspace']
  remote?: ModelCatalogClient['remote']
  connection?: {
    generation?: { subscribe(listener: () => void): () => void }
    rpc?: { call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown> }
  }
  on?(name: string, listener: () => void): () => void
}

export function apply(ctx: Context): void {
  const client = ctx as Client
  const logger = installClientPluginLogger(ctx, PLUGIN_NAME)
  mountModelSettingsChanges(client, PLUGIN_NAME)
  const host = bindHost(client)
  const chats = createFreeChatModel(host)
  const retryHost = bindRetryHost(client.connection?.rpc)
  const retries = createRetryModel({
    list: host.list,
    capabilities: () => retryHost.capabilities(),
    previewRetry: request => retryHost.preview(request),
    retry: retryCommitAndOpen(retryHost.commit, host.openSession),
  })
  const editHost = bindEditHost(client as unknown as Parameters<typeof bindEditHost>[0])
  const temporaryHost = bindTemporaryWorkspaceHost(client as unknown as Parameters<typeof bindTemporaryWorkspaceHost>[0])
  const temporary = createTemporaryWorkspaceModel(temporaryHost, undefined,
    () => uiText(copyLocale(client.locale?.getSnapshot().active), 'tempWorkspace'))
  const presenceHost = bindPresenceHost(client)
  const continues = createContinueModel(presenceHost)
  const welcomeBack = createWelcomeBackModel(presenceHost)
  const presenceConfig = createPresenceConfigModel(presenceHost)
  // Model catalog access uses the same dependency contract as every model menu.
  const settingsSubscriber = createModelSettingsSubscriber(client as unknown as Parameters<typeof createModelSettingsSubscriber>[0], PLUGIN_NAME, modelSettingsChangesIdentity(PLUGIN_NAME))
  const subscribeSettings = (onChange: () => void, onError?: (message: string) => void) =>
    settingsSubscriber.subscribe(onChange, onError)
  const modelCatalog = () => readModelCatalog(client)
  const subscribeCatalog = (onChange: () => void) => client.connection?.generation?.subscribe(onChange)
  client.effect(() => {
    const stops: Array<() => void> = []
    // The relay needs no host slot and no service; a non-browser host simply skips it.
    if (typeof document !== 'undefined') stops.push(installContextMenuForwarding(document))
    stops.push(client.slots.inject('sidebar.workspaces.session.menu.item', () => (
      client.slots.register({
        name: 'sidebar.workspaces.session.menu.item',
        id: DELETE_DIALOG_ID,
        order: 510,
      }, props => <DeleteMenuItem locale={client.locale} model={chats} {...props as MenuProps} />)
    )))
    stops.push(installTemporaryWorkspacePicker(client.slots as unknown as PickerRegistry, temporary,
      temporaryHost.createWorkspace, client.locale))
    stops.push(client.slots.inject('conversation.hero.options', () => (
      client.slots.register({
        name: 'conversation.hero.options',
        id: 'auto-continue',
        order: 30,
        inject: () => ({
          call: (endpoint: string, payload: unknown) => client.connection?.rpc?.call(TEMP_WORKSPACE_CHANNEL, endpoint, payload),
          subscribeGeneration: (listener: () => void) => client.connection?.generation?.subscribe(listener),
        }),
      }, props => (
        <AutoContinueOption
          sessionId={(props as { sessionId: string }).sessionId}
          call={(props as { call: (endpoint: string, payload: unknown) => Promise<unknown> }).call}
          subscribeGeneration={(props as { subscribeGeneration?: (listener: () => void) => (() => void) | undefined }).subscribeGeneration}
          useSession={(props as { useSession?: <T>(selector: (snapshot: import('./auto-continue-option.tsx').AutoContinueSessionSnapshotLike) => T) => T }).useSession}
          locale={useLiveLocale(client.locale)}
        />
      ))
    )))
    stops.push(client.slots.inject(USER_ACTIONS_SLOT, () => (
      client.slots.register({
        name: USER_ACTIONS_SLOT,
        id: USER_ACTIONS_ID,
        order: 10,
        inject: (sessionId: string) => ({ sessionId }),
      }, props => (
        <UserMessageActions
          messageId={(props as { messageId: string }).messageId}
          text={(props as { text: string }).text}
          sessionId={(props as { sessionId?: string }).sessionId ?? ''}
          locale={useLiveLocale(client.locale)}
          model={retries}
        />
      ))
    )))
    const placeholderBridge = createContinuePlaceholderBridge(client.slots as PlaceholderSlotRegistry)
    stops.push(() => placeholderBridge.dispose())
    stops.push(client.slots.inject(CONTINUE_GHOST_SLOT, () => (
      client.slots.register({
        name: CONTINUE_GHOST_SLOT,
        id: CONTINUE_GHOST_ID,
        order: 10,
      }, props => (
        <ContinueGhost
          sessionId={(props as { sessionId?: string }).sessionId}
          useInput={(props as { useInput?: never }).useInput}
          useSession={(props as { useSession?: never }).useSession}
          useSessionStatus={(props as { useSessionStatus?: never }).useSessionStatus}
          inputActions={(props as { inputActions?: never }).inputActions}
          locale={useLiveLocale(client.locale)}
          model={continues}
          placeholderBridge={placeholderBridge}
        />
      ))
    )))
    // The stock host has no additive user-action slot. Replace only its user
    // renderer, preserving the bubble, copy, and clock while adding exact-seq editing.
    stops.push(client.slots.inject('conversation.chat.node', () => (
      client.slots.register({ name: 'conversation.chat.node', key: 'user', locale: 'chat', priority: -10 }, props => {
        const input = props as unknown as Parameters<typeof UserNodeWithEdit>[0]
        return (
          <UserNodeWithEdit
            {...input}
            sessionId={(props as { sessionId?: string }).sessionId}
            locale={useLiveLocale(client.locale)}
            host={editHost}
            nativeRetry={retries}
          />
        )
      })
    )))
    // Recap card lives in the chat flow at the latest completed turn's tail,
    // after the shipped deliverables/plan/schedule entries (orders 0/0/20).
    stops.push(client.slots.inject(TURN_TAIL_SLOT, () => (
      client.slots.register({
        name: TURN_TAIL_SLOT,
        id: WELCOME_BACK_CARD_ID,
        order: 30,
      }, props => (
        <WelcomeBackCard
          sessionId={(props as { sessionId?: string }).sessionId}
          turn={(props as { turn?: WelcomeBackTurn }).turn}
          useChat={(props as { useChat?: never }).useChat}
          useInput={(props as { useInput?: never }).useInput}
          locale={useLiveLocale(client.locale)}
          model={welcomeBack}
        />
      ))
    )))
    // Session preferences contribute four rows to the shared Session
    // Management settings section. The kit-owned base service owns the page,
    // so this plugin neither registers a section itself nor falls back to the
    // General page. Every row's body mounts on first expand only, so model-
    // catalog and config reads do not run until the user opens it, and stays
    // mounted while collapsed so a fold never drops an in-progress draft.
    // The rows share presenceConfig (loads dedupe); the live settings change
    // stream reloads it at the plugin level, so the rows do not subscribe.
    const registerSettingsRow = (
      item: (typeof SESSION_SETTINGS_ITEMS)[number],
      testId: string,
      titleKey: UiTextKey,
      descKey: UiTextKey,
      body: (locale: CopyLocale, renderFactorySlot?: RenderFactorySlot) => React.ReactNode,
    ) => stops.push(registerSessionSettingsItem(
      ctx,
      item,
      slotProps => {
        const locale = useLiveLocale(client.locale)
        return (
          <SessionSettingsDetails testId={testId} titleKey={titleKey} descKey={descKey} locale={locale}>
            {body(locale, (slotProps as { renderFactorySlot?: RenderFactorySlot } | undefined)?.renderFactorySlot)}
          </SessionSettingsDetails>
        )
      },
    ))
    const catalogProps = { modelCatalog, subscribeCatalog }
    registerSettingsRow(
      SESSION_SETTINGS_ITEMS[0],
      'session-manager-composer-settings-item',
      'composerGroupTitle',
      'composerGroupHint',
      (locale, renderFactorySlot) => <ComposerSettings model={presenceConfig} locale={locale} renderFactorySlot={renderFactorySlot} {...catalogProps} />,
    )
    registerSettingsRow(
      SESSION_SETTINGS_ITEMS[1],
      'session-manager-auto-continue-settings-item',
      'autoContinueGroup',
      'autoContinueGroupHint',
      (locale, renderFactorySlot) => <AutoContinueSettings model={presenceConfig} locale={locale} renderFactorySlot={renderFactorySlot} {...catalogProps} />,
    )
    registerSettingsRow(
      SESSION_SETTINGS_ITEMS[2],
      'session-manager-return-settings-item',
      'returnGroupTitle',
      'returnGroupHint',
      (locale, renderFactorySlot) => <ReturnSettings model={presenceConfig} locale={locale} renderFactorySlot={renderFactorySlot} {...catalogProps} />,
    )
    registerSettingsRow(
      SESSION_SETTINGS_ITEMS[3],
      'session-manager-handoff-settings-item',
      'handoffGroupTitle',
      'handoffGroupHint',
      (locale, renderFactorySlot) => <HandoffSettings model={presenceConfig} locale={locale} renderFactorySlot={renderFactorySlot} {...catalogProps} />,
    )
    registerSettingsRow(
      SESSION_SETTINGS_ITEMS[4],
      'session-manager-agent-actions-settings-item',
      'agentActionsGroup',
      'agentActionsGroupHint',
      locale => <AgentActionsSettings model={presenceConfig} locale={locale} />,
    )
    stops.push(client.slots.inject('shell.overlay', () => (
      client.slots.register({
        name: 'shell.overlay',
        id: DELETE_DIALOG_ID,
        order: 40,
      }, () => {
        const locale = useLiveLocale(client.locale)
        return (
          <>
            <style>{freeChatCss}</style>
            <TemporaryWorkspaceNotice model={temporary} locale={locale} />
            <DeleteChatDialog model={chats} locale={locale} />
            <CreateNoticeDialog model={chats} locale={locale} />
          </>
        )
      })
    )))
    // Shared "default auxiliary model" card on the Models settings page: one
    // root-owned card for every participant plugin, released with this effect.
    stops.push(registerAuxiliaryModelSettings(ctx))
    // Return triggers: window refocus, tab visibility, current-session switch, first mount.
    const findCurrent = () => Object.values(client.sessions?.list.getSnapshot().byId ?? {})
      .find(row => (row?.retainedBy?.mainView ?? 0) > 0)?.id ?? ''
    let current = findCurrent()
    const onReturn = () => {
      const id = findCurrent()
      if (id !== '') void welcomeBack.check(id)
    }
    let lastThresholds: string | undefined
    let lastContinuation: string | undefined
    stops.push(presenceConfig.subscribe(() => {
      const config = presenceConfig.getSnapshot()
      if (config.phase !== 'ready' || config.saving || config.values === undefined) return
      const continuation = JSON.stringify([config.values.continueMode, config.values.continueText, config.values.ghostModel])
      if (continuation !== lastContinuation) {
        lastContinuation = continuation
        continues.invalidateAll()
      }
      const thresholds = `${config.values.recapMinutes}:${config.values.compactMinutes}`
      if (thresholds !== lastThresholds) {
        lastThresholds = thresholds
        welcomeBack.invalidate()
        onReturn()
      }
    }))
    // Keep synchronization alive even when the settings page is never opened.
    stops.push(subscribeSettings(() => { void presenceConfig.load() }))
    const refreshConfig = () => { void presenceConfig.load().then(onReturn) }
    const watchGeneration = client.connection?.generation?.subscribe(refreshConfig)
    if (watchGeneration) stops.push(watchGeneration)
    if (typeof window !== 'undefined') {
      const refreshOnReturn = refreshConfig
      const onVisibility = () => { if (!document.hidden) refreshOnReturn() }
      window.addEventListener('focus', refreshOnReturn)
      document.addEventListener('visibilitychange', onVisibility)
      const timer = setTimeout(refreshOnReturn, 1_500)
      // A continuously visible conversation must also cross an idle threshold
      // without requiring the user to blur the window or switch sessions.
      const idleTimer = setInterval(() => {
        if (!document.hidden) onReturn()
      }, 30_000)
      stops.push(() => {
        window.removeEventListener('focus', refreshOnReturn)
        document.removeEventListener('visibilitychange', onVisibility)
        clearTimeout(timer)
        clearInterval(idleTimer)
      })
    }
    const watchList = client.sessions?.list.subscribe(() => {
      const id = findCurrent()
      if (id !== current) {
        current = id
        if (id !== '') void welcomeBack.check(id)
      }
    })
    if (typeof watchList === 'function') stops.push(watchList)
    const reset = client.on?.('connection/reset', () => {
      logger.debug('connection.reset', 'Reloading Session Manager client state after connection reset.')
      void chats.reloadCapabilities()
      void retries.load()
      refreshConfig()
    })
    if (typeof reset === 'function') stops.push(reset)
    void chats.reloadCapabilities()
    void retries.load()
    return () => {
      chats.cancel()
      retries.cancel()
      temporary.cancel()
      continues.cancel()
      welcomeBack.cancel()
      presenceConfig.cancel()
      for (const stop of stops) stop()
    }
  })
}

function DeleteMenuItem(props: MenuProps & { locale?: LocaleService; model: FreeChatModel }): React.ReactElement | null {
  const locale = useLiveLocale(props.locale)
  const snapshot = useSyncExternalStore(props.model.subscribe, props.model.getSnapshot, props.model.getSnapshot)
  const [, setMenuOpen] = props.useMenuOpenState()
  if (!snapshot.controls.delete) return null
  return (
    <MenuItemButton danger onSelect={() => {
      props.model.requestDelete(props.sessionId)
      setMenuOpen(false)
    }}>
      {uiText(locale, 'deleteChat')}
    </MenuItemButton>
  )
}

function useLiveLocale(locale: LocaleService | undefined): CopyLocale {
  const active = useSyncExternalStore(
    listener => locale?.subscribe(listener) ?? (() => {}),
    () => locale?.getSnapshot().active ?? 'en',
    () => locale?.getSnapshot().active ?? 'en',
  )
  return copyLocale(active)
}

export type { FreeChatModel, RetryModel }
