'use client';
import {advisorEngagementEvent,type AdvisorLedger} from '@/lib/travel-advisor-engagement';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readChatEventStream, type ConsultationEvent } from '@/lib/chat-stream';
import type {VoiceTurnReceipt} from '@/lib/voice-turn-journal';
import type {
  AdminConfig,
  BookingHandoffEvent,
  Category,
  MonitorSubscription,
  OrchestratorResponse,
  ScoredOption,
  TravelerProfile,
  TripComponent,
  TripWorkspace,
} from '@/lib/contract';
import { SANDBOX_NOTICE } from '@/lib/contract';
import AdminPanel, { type ApiHealthRow, type ErrorLogRow } from '@/components/AdminPanel';
import AgentStrip, { type PendingAgent } from '@/components/AgentStrip';
import AlertsCenter, { type MonitorDraft } from '@/components/AlertsCenter';
import CompareDrawer from '@/components/CompareDrawer';
import TripPlannerPanel from '@/components/TripPlannerPanel';
import TravelTeamPanel, {travelTeamScope} from '@/components/TravelTeamPanel';
import type {TravelTeamUpdate} from '@/lib/travel-team-types';
import type {PlannerBrief} from '@/lib/trip-planner-types';
import type {PlannerView} from '@/lib/trip-planner-session';
import ConversationPanel, { type ChatMessage } from '@/components/ConversationPanel';
import TravelOptionsView from '@/components/TravelOptionsView';
import MemoryCenter from '@/components/MemoryCenter';
import DestinationExperience from '@/components/DestinationExperience';
import TripDetailsPanel from '@/components/TripDetailsPanel';
import TripWorkspacePanel from '@/components/TripWorkspacePanel';
import LivingTripControls from '@/components/LivingTripControls';
import ConciergeSuggestions from '@/components/ConciergeSuggestions';
import VoiceAvatarPanel from '@/components/VoiceAvatarPanel';
import CammyDemoChannels from '@/components/CammyDemoChannels';
import { CATEGORY_TEXT, optionId } from '@/components/OptionCard';

type TabKey = 'search' | 'alerts' | 'admin';
type ResearchOwner={controller:AbortController;scope?:string;jobId?:string;sequence:number};
type ResearchCompletion={owner:ResearchOwner;startingToken:string;data:OrchestratorResponse&{basisToken?:string;assistantBasisTokens?:string[]}};

const PUBLIC_PREVIEW = process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW === '1';
const PUBLIC_VOICE = process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE === '1';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'search', label: 'Plan your trip' },
  ...(PUBLIC_PREVIEW ? [] : [
    { key: 'alerts' as const, label: 'Alerts' },
    { key: 'admin' as const, label: 'Admin' },
  ]),
];

const TRACKED_ENDPOINTS = [
  '/api/chat',
  '/api/memory',
  '/api/trip',
  '/api/monitor',
  '/api/admin',
  '/api/voice/status',
];

const STARTERS = [
  'Find a hotel for four nights in Lisbon in May for two, walkable area, flexible cancellation',
  'Business class flights from New York to Tokyo in March, direct only, window seat',
  'Private yacht charter in Amalfi for six people in July',
  'Helicopter transfer from Nice airport to Monaco on 12 June',
];

function emptyHealth(): ApiHealthRow[] {
  return TRACKED_ENDPOINTS.map((name) => ({
    name,
    status: 'unknown',
    detail: 'No call has been made in this session.',
    checkedAt: null,
    latencyMs: null,
  }));
}

function componentKey(component: TripComponent): string {
  return `${component.category}:${component.resultRef.supplierName}:${component.resultRef.supplierProductId}`;
}

/** Waiting for saved context must remain interruptible by Stop or trip changes. */
async function waitForConversation(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  try {
    await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      abort = () => reject(new DOMException('Request cancelled.', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    })]);
    signal.throwIfAborted();
  } finally { if (abort) signal.removeEventListener('abort', abort); }
}

export default function Page() {
  const [tab, setTab] = useState<TabKey>('search');

  const [plannerView, setPlannerView]=useState<PlannerView|null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [response, setResponse] = useState<OrchestratorResponse | null>(null);
  const [voiceInterim, setVoiceInterim] = useState<string | null>(null);

  const [profile, setProfile] = useState<TravelerProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);

  const [trip, setTrip] = useState<TripWorkspace | null>(null);
  const [tripLoading, setTripLoading] = useState(true);
  const [tripError, setTripError] = useState<string | null>(null);
  const [tripBusy, setTripBusy] = useState(false);

  const [monitors, setMonitors] = useState<MonitorSubscription[]>([]);
  const [monitorLoading, setMonitorLoading] = useState(true);
  const [monitorError, setMonitorError] = useState<string | null>(null);
  const [monitorBusy, setMonitorBusy] = useState(false);

  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [configBusy, setConfigBusy] = useState(false);

  const [health, setHealth] = useState<ApiHealthRow[]>(emptyHealth);
  const [errorLog, setErrorLog] = useState<ErrorLogRow[]>([]);

  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [busyOptionId, setBusyOptionId] = useState<string | null>(null);

  const researchRequest = useRef<AbortController | null>(null);
  const researchAttempt = useRef<string | undefined>();
  const [researchTick, setResearchTick] = useState(0);
  const [researchStage,setResearchStage]=useState<string|null>(null);
  const [researchError,setResearchError]=useState<string|null>(null);
  const [pendingClarification,setPendingClarification]=useState<string|null>(null);
  const [researchAnnouncement, setResearchAnnouncement] = useState<{id:string;text:string;required?:boolean}|null>(null);
  const [travelTeam,setTravelTeam]=useState<TravelTeamUpdate|null>(null);
  const [voiceEngagementReady,setVoiceEngagementReady]=useState(true);
  const engagementReady=useRef(true);
  const [advisorTick,setAdvisorTick]=useState(0);
  const cancelSpeculationRef=useRef<(adopt?:{text:string})=>void>(()=>{});
  const advisorRequest=useRef<{controller:AbortController;scope?:string;jobId:string}|null>(null);
  const advisorAttempts=useRef(new Map<string,AdvisorLedger>());
  const currentTeam=useRef<TravelTeamUpdate|null>(null);currentTeam.current=travelTeam;
  const teamRequest=useRef<ResearchOwner|null>(null);
  const pendingResearchCompletion=useRef<ResearchCompletion|null>(null);
  const currentBrief=useRef<PlannerBrief|null>(null);currentBrief.current=plannerView?.brief??null;
  const lastRequestRef = useRef<string>('');
  const conversationRevision = useRef(0);
  const conversationScope = useRef<string | undefined>(undefined);
  const visibleConversation = useRef<ChatMessage[]>([]);
  const conversationRecovery = useRef<{ tripId?: string; promise: Promise<void>; failed: boolean } | null>(null);
  const conversationTransition = useRef<Promise<unknown> | null>(null);
  const bootstrap = useRef<Promise<TripWorkspace | null | undefined> | null>(null);
  const consultationFirstAvailable=useRef(false);
  const acceptedConversation = useRef<{ token?: string; messages: ChatMessage[] }>({ messages: [] });
  const chatRequest = useRef<{ controller: AbortController; source: 'typed' | 'voice';committed?:boolean } | null>(null);
  const voiceAcceptance=useRef<Promise<void>>(Promise.resolve());
  const voiceReceipt=useRef<{turnId:string;scope?:string}|null>(null);
  const unsavedVoice=useRef<{turnId:string;text:string;scope?:string;source:'typed'|'voice'}[]>([]);
  const lastVoiceInput=useRef<{turnId:string;text:string;scope?:string}|null>(null);
  const voiceStopGeneration=useRef(0);
  const voiceCallControllers=useRef(new Map<AbortController,'typed'|'voice'>());
  const lastVoiceAcceptance=useRef<{turnId:string;text:string;supersedes?:string;scope?:string;fragmentIds:string[];pending:boolean}|null>(null);

  const publishMessages = useCallback((next: ChatMessage[]) => { visibleConversation.current = next; setMessages(next); }, []);

  // A server-committed result may reach the browser while the foreground's
  // response is still arriving. Retain it until that foreground adopts its
  // token; never drop success merely because the local request is finishing.
  const reconcileResearchCompletion=useCallback(()=>{
    const pending=pendingResearchCompletion.current;
    if(!pending)return 'none' as const;
    const {owner,data,startingToken}=pending;
    if(owner.controller.signal.aborted||teamRequest.current!==owner||conversationScope.current!==owner.scope){pendingResearchCompletion.current=null;return 'discarded' as const;}
    if(chatRequest.current&&!chatRequest.current.committed)return 'waiting' as const;
    pendingResearchCompletion.current=null;
    const basis=data.basisToken??startingToken;
    const ancestry=data.assistantBasisTokens;
    const sameTravelerBasis=Array.isArray(ancestry)&&ancestry.length<=8&&ancestry.every(token=>typeof token==='string')&&ancestry.includes(acceptedConversation.current.token??'');
    if(acceptedConversation.current.token!==basis&&!sameTravelerBasis)return 'discarded' as const;
    const silentUpdate=data.researchPresentation==='silent_update';
    acceptedConversation.current={token:typeof data.conversationToken==='string'?data.conversationToken:startingToken,messages:silentUpdate?acceptedConversation.current.messages:[...acceptedConversation.current.messages,{role:'assistant',content:data.reply}]};
    setResponse(data);setPlannerView(data.planner??null);
    if(!silentUpdate){
      publishMessages([...visibleConversation.current,{role:'assistant',content:data.reply}]);
      setResearchAnnouncement(current=>current?.required?current:{id:data.requestId,text:data.spokenReply||data.reply});
    }
    return 'applied' as const;
  },[publishMessages]);
  useEffect(()=>{if(!chatLoading)reconcileResearchCompletion();},[chatLoading,reconcileResearchCompletion]);


  const cancelAdvisor=useCallback(()=>{advisorRequest.current?.controller.abort();advisorRequest.current=null;},[]);
  const handleEngagementReady=useCallback((ready:boolean)=>{engagementReady.current=ready;setVoiceEngagementReady(ready);if(!ready)cancelAdvisor();},[cancelAdvisor]);
  useEffect(()=>()=>cancelAdvisor(),[cancelAdvisor]);

  const cancelChat = useCallback((voiceOnly = false) => {
    const pending = chatRequest.current;
    if (!pending || (voiceOnly && pending.source !== 'voice')) return false;
    chatRequest.current = null;
    pending.controller.abort();
    return true;
  }, []);

  useEffect(() => () => { cancelChat(); }, [cancelChat]);

  const logError = useCallback((scope: string, message: string) => {
    setErrorLog((prior) =>
      [
        {
          id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
          at: new Date().toISOString(),
          scope,
          message,
        },
        ...prior,
      ].slice(0, 60),
    );
  }, []);

  const recordHealth = useCallback(
    (name: string, row: Omit<ApiHealthRow, 'name'>) => {
      setHealth((prior) => {
        const next = prior.some((item) => item.name === name)
          ? prior.map((item) => (item.name === name ? { name, ...row } : item))
          : [...prior, { name, ...row }];
        return next;
      });
    },
    [],
  );

  /**
   * One request path for every call. An error is never swallowed into an empty
   * result: a bad status or an unparsable body throws, so a failure always
   * reaches the operator as text rather than as a blank panel.
   */
  const call = useCallback(
    async <T,>(endpoint: string, init?: RequestInit, events?:{onTeamUpdate?:(update:TravelTeamUpdate)=>void;onAcceptedResult?:(body:unknown)=>void;onConsultationResult?:(event:ConsultationEvent)=>void}): Promise<T> => {
      const started = performance.now();
      try {
        const res = await fetch(endpoint, {
          ...init,
          headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
        });
        if (init?.signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError');
        if (res.headers.get('content-type')?.includes('text/event-stream')) {
          const parsed = await readChatEventStream(res, {signal:init?.signal??undefined,onTeamUpdate:events?.onTeamUpdate,onAcceptedResult:events?.onAcceptedResult,onConsultationResult:events?.onConsultationResult,onProgress:stage=>{
            const labels:Record<string,string>={understanding_request:'Understanding your trip and preferences',searching_sources:'Finding and checking real public prices',building_itinerary:'Putting your itinerary and budget together',answering:'Preparing your reply'};
            if(endpoint==='/api/chat'&&labels[stage])setStatusLine(labels[stage]);
            if(endpoint==='/api/research'&&labels[stage])setResearchStage(labels[stage]);
          }});
          if (init?.signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError');
          recordHealth(endpoint,{status:'ok',detail:'Last call succeeded.',checkedAt:new Date().toISOString(),latencyMs:performance.now()-started});
          return parsed as T;
        }
        const text = await res.text();
        const latency = performance.now() - started;
        if (init?.signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError');
        if (!res.ok) {
          let detail = `${res.status} ${res.statusText}`;
          try {
            const parsed = JSON.parse(text) as { error?: string };
            if (parsed.error) detail = parsed.error;
          } catch {
            if (text) detail = text.slice(0, 300);
          }
          recordHealth(endpoint, {
            status: 'failed',
            detail,
            checkedAt: new Date().toISOString(),
            latencyMs: latency,
          });
          throw new Error(detail);
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          recordHealth(endpoint, {
            status: 'degraded',
            detail: 'Response body was not valid JSON.',
            checkedAt: new Date().toISOString(),
            latencyMs: latency,
          });
          throw new Error(`${endpoint} returned a body that is not valid JSON.`);
        }
        recordHealth(endpoint, {
          status: 'ok',
          detail: 'Last call succeeded.',
          checkedAt: new Date().toISOString(),
          latencyMs: latency,
        });
        return parsed as T;
      } catch (error) {
        if (init?.signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError');
        const message = error instanceof Error ? error.message : 'Request failed.';
        if (!/returned a body that is not valid JSON/.test(message)) {
          recordHealth(endpoint, {
            status: 'failed',
            detail: message,
            checkedAt: new Date().toISOString(),
            latencyMs: performance.now() - started,
          });
        }
        logError(endpoint, message);
        throw error instanceof Error ? error : new Error(message);
      }
    },
    [logError, recordHealth],
  );

  /* ----------------------------- initial loads ----------------------------- */

  const loadProfile = useCallback(async () => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      setProfile(await call<TravelerProfile>('/api/memory'));
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : 'Profile could not be loaded.');
    } finally {
      setProfileLoading(false);
    }
  }, [call]);

  const loadTrip = useCallback(async () => {
    setTripLoading(true);
    setTripError(null);
    try {
      const saved = await call<TripWorkspace | null>(conversationScope.current ? `/api/trip?tripId=${encodeURIComponent(conversationScope.current)}` : '/api/trip');
      const next = saved?.tripId && Array.isArray(saved.components) ? saved : null;
      setTrip(next);
      return next;
    } catch (error) {
      setTripError(error instanceof Error ? error.message : 'Trip could not be loaded.');
      return undefined;
    } finally {
      setTripLoading(false);
    }
  }, [call]);

  const loadConversation = useCallback((tripId?: string,force=false): Promise<void> => {
    consultationFirstAvailable.current=false;
    const revision = conversationRevision.current;
    const recovery = { tripId, promise: Promise.resolve(), failed: false };
    conversationRecovery.current = recovery;
    recovery.promise = (async () => {
      try {
        const recovered = await call<{ conversationToken?: string; messages: ChatMessage[]; acceptedMessages: ChatMessage[]; planner?:PlannerView;consultationFirst?:boolean;pendingClarification?:string;pendingVoice?:{turnId:string;text:string;consultation?:ConsultationEvent;pendingClarification?:string} } | null>(tripId ? `/api/chat?tripId=${encodeURIComponent(tripId)}` : '/api/chat');
        if (conversationRecovery.current === recovery && revision === conversationRevision.current && (force||acceptedConversation.current.messages.length === 0)) {
          consultationFirstAvailable.current=recovered?.consultationFirst===true;
          acceptedConversation.current = recovered ? { token: recovered.conversationToken, messages: recovered.acceptedMessages } : { messages: [] };
          voiceReceipt.current=recovered?.pendingVoice?{turnId:recovered.pendingVoice.turnId,scope:tripId}:null;
          publishMessages([...(recovered?.messages ?? []),...(recovered?.pendingVoice?[{role:'user' as const,content:recovered.pendingVoice.text},...(recovered.pendingVoice.consultation?[{role:'assistant' as const,content:recovered.pendingVoice.consultation.reply}]:[])]:[])]);
          setPendingClarification(recovered?.pendingClarification??recovered?.pendingVoice?.pendingClarification??null);
          setPlannerView(recovered?.planner??null);
        }
      } catch (error) {
        recovery.failed = true;
        if (conversationRecovery.current === recovery && revision === conversationRevision.current) setChatError(error instanceof Error ? error.message : 'Your previous conversation could not be reopened.');
        throw error;
      }
    })();
    return recovery.promise;
  }, [call, publishMessages]);

  const loadMonitors = useCallback(async () => {
    setMonitorLoading(true);
    setMonitorError(null);
    try {
      const data = await call<MonitorSubscription[]>('/api/monitor');
      setMonitors(Array.isArray(data) ? data : []);
    } catch (error) {
      setMonitorError(error instanceof Error ? error.message : 'Monitors could not be loaded.');
    } finally {
      setMonitorLoading(false);
    }
  }, [call]);

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    setConfigError(null);
    try {
      setConfig(await call<AdminConfig>('/api/admin'));
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : 'Admin config could not be loaded.');
    } finally {
      setConfigLoading(false);
    }
  }, [call]);

  useEffect(() => {
    // Establish the browser session before parallel private reads.
    bootstrap.current ??= loadTrip();
    let current = true;
    void bootstrap.current.then(saved => {
      if (!current) return;
      void loadProfile();
      conversationScope.current = saved?.tripId;
      void loadConversation(saved?.tripId).catch(() => undefined);
      if (!PUBLIC_PREVIEW) { void loadMonitors(); void loadConfig(); }
    });
    return () => { current = false; };
  }, [loadProfile, loadTrip, loadMonitors, loadConfig, loadConversation]);

  const chooseTrip = useCallback((next: TripWorkspace | null) => {
    if (!next || next.tripId !== conversationScope.current) {
      for(const controller of voiceCallControllers.current.keys())controller.abort();
      voiceStopGeneration.current+=1;voiceReceipt.current=null;lastVoiceInput.current=null;lastVoiceAcceptance.current=null;unsavedVoice.current=[];
      cancelSpeculationRef.current();cancelAdvisor();pendingResearchCompletion.current=null;researchRequest.current?.abort();researchAttempt.current=undefined;teamRequest.current=null;setTravelTeam(null);setResearchAnnouncement(null);
      cancelChat(); conversationRevision.current += 1;
      conversationScope.current = next?.tripId;
      conversationTransition.current = null;
      acceptedConversation.current = { messages: [] };
      publishMessages([]); setResponse(null); setPlannerView(null); setChatError(null); setChatLoading(false); setCompareIds([]);
      if (next) void loadConversation(next.tripId).catch(() => undefined);
      else conversationRecovery.current = { promise: Promise.resolve(), failed: false };
    }
    setTrip(next);
  }, [cancelAdvisor, cancelChat, loadConversation, publishMessages]);

  /* ------------------------------- chat flow ------------------------------- */

  const pendingAgents = useMemo<PendingAgent[]>(() => {
    if (PUBLIC_PREVIEW) return [{ category: 'hotel', label: 'Travel orchestrator' }];
    if (!config) return [{ category: 'hotel', label: 'Orchestrator' }];
    return (Object.keys(config.agentsEnabled) as Category[])
      .filter((category) => config.agentsEnabled[category])
      .map((category) => ({ category, label: `${CATEGORY_TEXT[category]} agent` }));
  }, [config]);

  // Subsequent progress comes from actual server phases, never a simulated timer.
  useEffect(() => {
    setStatusLine(chatLoading ? 'Busola is thinking about your request' : null);
  }, [chatLoading]);

  const runChat = useCallback(
    async (text: string, options: { replaceLastUser?: boolean; retryItinerary?: boolean; source?: 'typed' | 'voice';signal?:AbortSignal;voiceReceipt?:VoiceTurnReceipt;onCommittedReply?:(text:string)=>void;onConsultationReply?:(text:string)=>void } = {}): Promise<OrchestratorResponse> => {
      cancelSpeculationRef.current(options.source==='voice'?{text}:undefined);cancelAdvisor();cancelChat();setResearchAnnouncement(null);
      const pending = { controller: new AbortController(), source: options.source ?? 'typed' as const,committed:false };
      chatRequest.current = pending;
      const cancelOwned=()=>pending.controller.abort();
      options.signal?.addEventListener('abort',cancelOwned,{once:true});
      if(options.signal?.aborted)pending.controller.abort();
      lastRequestRef.current = text;
      setChatLoading(true);
      setChatError(null);setPendingClarification(null);
      try {
        if (bootstrap.current) await waitForConversation(bootstrap.current, pending.controller.signal);
        if (conversationTransition.current) await waitForConversation(conversationTransition.current, pending.controller.signal);
        const recovery = conversationRecovery.current;
        if (recovery) await waitForConversation(recovery.failed ? loadConversation(recovery.tripId) : recovery.promise, pending.controller.signal);
        if (chatRequest.current !== pending) throw new DOMException('Request cancelled.', 'AbortError');
        conversationRevision.current += 1;
        const visible = options.voiceReceipt?.base.messages??visibleConversation.current;
        const baseMessages = options.replaceLastUser
          ? visible.filter((message, index) => !(index === visible.length - 1 && message.role === 'user')) : visible;
        const outgoing: ChatMessage[] = [...baseMessages, { role: 'user', content: text }];
        const accepted = options.voiceReceipt?{token:options.voiceReceipt.base.token,messages:options.voiceReceipt.base.userTexts.map(content=>({role:'user' as const,content}))}:acceptedConversation.current;
        const requestMessages: ChatMessage[] = [...accepted.messages, { role: 'user', content: text }];
        publishMessages(outgoing);
        let early:OrchestratorResponse|undefined,consultation:ConsultationEvent|undefined;
        const revision=conversationRevision.current;
        const applyAccepted=(data:OrchestratorResponse)=>{
          if(chatRequest.current!==pending||pending.controller.signal.aborted)return;
          const delivered=consultation&&data.consultationDeliveryId===consultation.deliveryId;
          acceptedConversation.current={token:data.conversationToken,messages:[...requestMessages,{role:'assistant',content:delivered?consultation!.reply:data.reply}]};
          if(options.source!=='voice'){voiceReceipt.current=null;lastVoiceInput.current=null;}
          setResponse(data);setPlannerView(data.planner??null);
          publishMessages(delivered?[...outgoing,{role:'assistant',content:consultation!.reply},...(data.consultationFollowup==='failure'?[{role:'assistant' as const,content:data.reply}]:[])]:[...outgoing,{role:'assistant',content:data.reply}]);
          setPendingClarification(data.pendingClarification??null);
          if(delivered&&data.pendingClarification)setResearchAnnouncement({id:data.requestId+'-clarification',text:data.pendingClarification,required:true});
          if(data.trip)setTrip(data.trip);setCompareIds([]);
        };
        const data = await call<OrchestratorResponse>('/api/chat', {
          method: 'POST',
          headers: {Accept:'text/event-stream'},
          signal: pending.controller.signal,
          body: JSON.stringify({
            plannerMode: 'guided',
            channel:options.source??'typed',
            ...(options.voiceReceipt?{voiceTurn:{turnId:options.voiceReceipt.turnId,revision:options.voiceReceipt.revision}}:{}),
            ...(options.retryItinerary ? { retryItinerary: true } : {}),
            messages: requestMessages.map((message) => ({ role: message.role, content: message.content })),
            ...(accepted.token ? { conversationToken: accepted.token } : {}),
            ...(conversationScope.current ? { tripId: conversationScope.current } : {}),
          }),
        },{onConsultationResult:event=>{
          if(chatRequest.current!==pending||pending.controller.signal.aborted||conversationRevision.current!==revision||consultation)return;
          if(options.voiceReceipt&&(event.turnId!==options.voiceReceipt.turnId||event.revision!==options.voiceReceipt.revision))return;
          consultation=event;publishMessages([...outgoing,{role:'assistant',content:event.reply}]);
          // An actual journaled question can be answered while its decision
          // tail is pending; this does not accept any trip facts or token.
          setChatLoading(false);
          options.onConsultationReply?.(event.reply);
        },onAcceptedResult:body=>{
          if(chatRequest.current!==pending||pending.controller.signal.aborted)return;
          early=body as OrchestratorResponse;applyAccepted(early);pending.committed=true;setChatLoading(false);
          if(!consultation)options.onCommittedReply?.(early.spokenReply||early.reply);
        }});
        if (chatRequest.current !== pending || pending.controller.signal.aborted) {
          throw new DOMException('Request cancelled.', 'AbortError');
        }
        if(options.voiceReceipt&&(data as OrchestratorResponse&{voicePending?:boolean}).voicePending){
          setResponse(data);setPlannerView(data.planner??null);
          if(consultation&&data.consultationDeliveryId===consultation.deliveryId&&data.consultationFollowup==='failure')setResearchAnnouncement({id:data.requestId+'-failure',text:data.reply,required:true});
          publishMessages([...outgoing,...(consultation?[{role:'assistant' as const,content:consultation.reply}]:[]),{role:'assistant',content:data.reply}]);
          return data;
        }
        if(early){
          // The committed core is already displayed/spoken. Tail receipts may
          // refresh the profile, but must not replay the answer or planner.
          if((data as OrchestratorResponse&{profileLearning?:unknown}).profileLearning)void loadProfile();
          return data;
        }
        applyAccepted(data);
        if ((data as OrchestratorResponse & {profileLearning?:unknown}).profileLearning) void loadProfile();
        return data;
      } catch (error) {
        if (chatRequest.current !== pending || pending.controller.signal.aborted) {
          throw new DOMException('Request cancelled.', 'AbortError');
        }
        const message = error instanceof Error ? error.message : 'The request failed.';
        setChatError(message);
        throw error instanceof Error ? error : new Error(message);
      } finally {
        options.signal?.removeEventListener('abort',cancelOwned);
        if (chatRequest.current === pending) {
          chatRequest.current = null;
          setChatLoading(false);
          reconcileResearchCompletion();
        }
      }
    },
    [call, cancelAdvisor, cancelChat, loadConversation, loadProfile, publishMessages,reconcileResearchCompletion],
  );

  // Background research owns a separate request; a new traveler turn must not
  // cancel it or lock the microphone/input while public sources are being read.
  useEffect(() => {
    if(pendingResearchCompletion.current&&reconcileResearchCompletion()!=='discarded')return;
    const token=acceptedConversation.current.token;
    if(chatLoading||(chatRequest.current&&!chatRequest.current.committed)||!plannerView?.researchPending||!token||researchRequest.current||researchAttempt.current===token)return;
    const controller=new AbortController(),scope=conversationScope.current;
    researchRequest.current=controller;researchAttempt.current=token;setResearchError(null);setTravelTeam(null);setResearchStage('Research delegated to the travel team');
    const ownedTeam={controller,scope,sequence:0,jobId:undefined as string|undefined};teamRequest.current=ownedTeam;pendingResearchCompletion.current=null;
    void call<OrchestratorResponse>('/api/research',{method:'POST',signal:controller.signal,
      body:JSON.stringify({conversationToken:token,...(scope?{tripId:scope}:{})})},{onTeamUpdate:update=>{
      if(controller.signal.aborted||researchRequest.current!==controller||teamRequest.current!==ownedTeam||conversationScope.current!==scope)return;
      if(ownedTeam.jobId&&ownedTeam.jobId!==update.jobId||update.sequence<=ownedTeam.sequence)return;
      if(currentBrief.current&&travelTeamScope(currentBrief.current)!==travelTeamScope(update.brief))return;
      ownedTeam.jobId=update.jobId;ownedTeam.sequence=update.sequence;setTravelTeam(update);
    }}).then(data=>{
      if(controller.signal.aborted||conversationScope.current!==scope||teamRequest.current!==ownedTeam)return;
      pendingResearchCompletion.current={owner:ownedTeam,startingToken:token,data};
      reconcileResearchCompletion();
    }).catch(error=>{
      if(!controller.signal.aborted&&conversationScope.current===scope&&acceptedConversation.current.token===token)
        setResearchError(error instanceof Error?error.message:'Research could not finish. Your conversation is preserved.');
    }).finally(()=>{if(researchRequest.current===controller){researchRequest.current=null;setResearchStage(null);setResearchTick(t=>t+1);}});
  },[chatLoading,plannerView,researchTick,call,publishMessages,reconcileResearchCompletion]);
  useEffect(()=>()=>{pendingResearchCompletion.current=null;researchRequest.current?.abort();},[]);
  useEffect(()=>{if(travelTeam&&plannerView?.brief&&travelTeamScope(travelTeam.brief)!==travelTeamScope(plannerView.brief))setTravelTeam(null);},[travelTeam,plannerView?.brief]);

  // Meaningful delegation, traveler answers and findings may invite a bounded consultation.
  // A paced wake gives the AI a new opportunity during long searches; never scripted chatter.
  useEffect(()=>{
    if(!travelTeam||!['researching','coordinating'].includes(travelTeam.stage))return;
    const timer=setInterval(()=>setAdvisorTick(tick=>tick+1),1000);
    return()=>clearInterval(timer);
  },[travelTeam?.jobId,travelTeam?.stage]);
  // No synthetic traveler message is submitted.
  useEffect(()=>{
    if(chatLoading||!voiceEngagementReady||voiceInterim?.trim()||input.trim()||!travelTeam||!['researching','coordinating'].includes(travelTeam.stage)){
      cancelAdvisor();return;
    }
    if(!researchRequest.current)return;
    if(currentBrief.current&&travelTeamScope(currentBrief.current)!==travelTeamScope(travelTeam.brief))return;
    const last=acceptedConversation.current.messages.at(-1);
    if(last?.role==='assistant'&&/[?？]/.test(last.content))return;
    const token=acceptedConversation.current.token,scope=conversationScope.current;
    const ledger=advisorAttempts.current.get(travelTeam.jobId)??{events:[],published:0};
    const event=advisorEngagementEvent(travelTeam,acceptedConversation.current.messages,ledger);
    if(!token||advisorRequest.current||!event)return;
    const owned={controller:new AbortController(),scope,jobId:travelTeam.jobId};
    advisorAttempts.current.set(owned.jobId,{...ledger,events:[...ledger.events,event.key].slice(-12),lastAttemptAt:Date.now(),...(event.reason==='research_continues'?{idleAttempts:{turn:acceptedConversation.current.messages.filter(message=>message.role==='user').length,count:(ledger.idleAttempts?.turn===acceptedConversation.current.messages.filter(message=>message.role==='user').length?ledger.idleAttempts.count:0)+1}}:{})});advisorRequest.current=owned;
    void call<{status:'waiting'|'superseded'|'published';basisToken?:string;conversationToken?:string;reply?:string;requestId?:string}>('/api/advisor',{
      method:'POST',signal:owned.controller.signal,body:JSON.stringify({conversationToken:token,jobId:owned.jobId,...(scope?{tripId:scope}:{})}),
    }).then(data=>{
      if(owned.controller.signal.aborted||advisorRequest.current!==owned||conversationScope.current!==scope||(chatRequest.current&&!chatRequest.current.committed)||!engagementReady.current||currentTeam.current?.jobId!==owned.jobId||!['researching','coordinating'].includes(currentTeam.current.stage))return;
      if(data.status!=='published'||typeof data.basisToken!=='string'||acceptedConversation.current.token!==data.basisToken||typeof data.conversationToken!=='string'||!data.conversationToken||typeof data.reply!=='string'||!data.reply.trim())return;
      const publishedLedger=advisorAttempts.current.get(owned.jobId)??ledger;advisorAttempts.current.set(owned.jobId,{...publishedLedger,published:publishedLedger.published+1});
      acceptedConversation.current={token:data.conversationToken,messages:[...acceptedConversation.current.messages,{role:'assistant',content:data.reply}]};
      publishMessages([...visibleConversation.current,{role:'assistant',content:data.reply}]);
      const nextAnnouncement={id:data.requestId||owned.jobId+'-advisor',text:data.reply};
      setResearchAnnouncement(current=>current?.required?current:nextAnnouncement);
    }).catch(()=>{/* Optional check-in failure never interrupts the traveler or retries automatically. */})
      .finally(()=>{if(advisorRequest.current===owned){advisorRequest.current=null;setAdvisorTick(tick=>tick+1);}});
  },[travelTeam,chatLoading,voiceEngagementReady,voiceInterim,input,messages,advisorTick,call,cancelAdvisor,publishMessages]);


  const speculativeRequest=useRef<{controller:AbortController;body:{text:string;conversationToken?:string;tripId?:string;supersedes?:string}}|null>(null);
  const handleSpeculate=useCallback((text?:string)=>{
    if(process.env.NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER!=='1')return;
    const old=speculativeRequest.current;
    if(old&&text?.trim()===old.body.text&&old.body.conversationToken===acceptedConversation.current.token&&old.body.tripId===conversationScope.current)return;
    let cancelled:Promise<unknown>=Promise.resolve();
    if(old){old.controller.abort();speculativeRequest.current=null;cancelled=call('/api/speculate',{method:'POST',body:JSON.stringify({...old.body,text:'',cancel:true})}).catch(()=>{});}
    if(!text?.trim())return;
    const body={text:text.trim(),conversationToken:acceptedConversation.current.token,tripId:conversationScope.current,supersedes:voiceReceipt.current&&voiceReceipt.current.scope===conversationScope.current?voiceReceipt.current.turnId:undefined};
    const owned={controller:new AbortController(),body};speculativeRequest.current=owned;
    void cancelled.then(()=>{if(!owned.controller.signal.aborted)return call('/api/speculate',{method:'POST',signal:owned.controller.signal,body:JSON.stringify(body)});}).catch(()=>{});
  },[call]);
  cancelSpeculationRef.current=adopt=>{const old=speculativeRequest.current;if(adopt&&old&&old.body.text===adopt.text.trim()&&old.body.conversationToken===acceptedConversation.current.token&&old.body.tripId===conversationScope.current){speculativeRequest.current=null;return;}handleSpeculate();};
  useEffect(()=>()=>{cancelSpeculationRef.current();},[]);

  const handleVoiceTurn = useCallback(
    async (text: string,options?:{signal?:AbortSignal;turnId?:string;source?:'typed'|'voice';onCommittedReply?:(text:string)=>void;onConsultationReply?:(text:string)=>void}): Promise<string> => {
      const owned=new AbortController();voiceCallControllers.current.set(owned,options?.source??'voice');
      const signal=options?.signal?AbortSignal.any([owned.signal,options.signal]):owned.signal;
      if(options?.source==='typed')setChatLoading(true);
      try{
      if(bootstrap.current)await waitForConversation(bootstrap.current,signal);
      if(conversationTransition.current)await waitForConversation(conversationTransition.current,signal);
      const reopening=conversationRecovery.current;
      if(reopening)await waitForConversation(reopening.failed?loadConversation(reopening.tripId):reopening.promise,signal);
      signal.throwIfAborted();
      const scope=conversationScope.current,turnId=options?.turnId??crypto.randomUUID(),stopGeneration=voiceStopGeneration.current;
      const fragment={turnId,text,scope,source:options?.source??'voice' as const};
      const retry=lastVoiceInput.current?.turnId===turnId&&lastVoiceInput.current.scope===scope;
      const previousVoice=lastVoiceInput.current;
      if(!retry)unsavedVoice.current.push(fragment);
      lastVoiceInput.current=fragment;
      let receipt:VoiceTurnReceipt|undefined;
      // Serialize only the inexpensive acceptance/readback, never model work.
      // Acceptance is not cancelled with an obsolete inference: words already
      // spoken must remain recoverable even when a continuation arrives.
      const acceptance=voiceAcceptance.current.catch(()=>{}).then(async()=>{
        if(conversationScope.current!==scope)throw new DOMException('Conversation changed.','AbortError');
        if(bootstrap.current)await waitForConversation(bootstrap.current,signal);
        if(conversationTransition.current)await waitForConversation(conversationTransition.current,signal);
        const recovery=conversationRecovery.current;if(recovery)await waitForConversation(recovery.failed?loadConversation(recovery.tripId):recovery.promise,signal);
        signal.throwIfAborted();
        if(conversationScope.current!==scope)throw new DOMException('Conversation changed.','AbortError');
        const unfinished=lastVoiceAcceptance.current;
        if(unfinished?.pending&&unfinished.scope===scope){
          // An acceptance may have committed even if its HTTP receipt was lost.
          // Read it back with exactly the same idempotent request before adding
          // newer words; never guess whether the first fragment was saved.
          const recovered=await call<VoiceTurnReceipt>('/api/voice/turn',{method:'POST',body:JSON.stringify({turnId:unfinished.turnId,text:unfinished.text,...(unfinished.supersedes?{supersedes:unfinished.supersedes}:{}),...(scope?{tripId:scope}:{})})});
          voiceReceipt.current={turnId:recovered.turnId,scope};unfinished.pending=false;
          const ids=new Set(unfinished.fragmentIds);unsavedVoice.current=unsavedVoice.current.filter(v=>!ids.has(v.turnId));
        }
        const index=unsavedVoice.current.findIndex(v=>v.turnId===turnId);
        const pieces=index>=0?unsavedVoice.current.slice(0,index+1).filter(v=>v.scope===scope):[];
        const last=voiceReceipt.current;
        const requestText=retry?(lastVoiceAcceptance.current?.turnId===turnId?lastVoiceAcceptance.current.text:previousVoice!.text):pieces.map(v=>v.text).join(' ');
        // A retry reuses the exact accepted fragment and parent identity.
        const supersedes=retry?(lastVoiceAcceptance.current?.turnId===turnId?lastVoiceAcceptance.current.supersedes:undefined):last&&last.scope===scope?last.turnId:undefined;
        const accepting={turnId,text:requestText,supersedes,scope,fragmentIds:pieces.map(v=>v.turnId),pending:true};lastVoiceAcceptance.current=accepting;
        receipt=await call<VoiceTurnReceipt>('/api/voice/turn',{method:'POST',body:JSON.stringify({turnId,text:requestText,...(supersedes?{supersedes}:{}),...(scope?{tripId:scope}:{})})});
        accepting.pending=false;
        voiceReceipt.current={turnId:receipt.turnId,scope};
        const acceptedIds=new Set(pieces.map(v=>v.turnId));unsavedVoice.current=unsavedVoice.current.filter(v=>!acceptedIds.has(v.turnId));
      });
      voiceAcceptance.current=acceptance;
      await waitForConversation(acceptance,signal);signal.throwIfAborted();
      if(stopGeneration!==voiceStopGeneration.current||scope!==conversationScope.current)throw new DOMException('Voice stopped or conversation changed.','AbortError');
      if(receipt?.appliedReply){
        acceptedConversation.current={token:receipt.base.token,messages:receipt.base.userTexts.map(content=>({role:'user',content}))};
        publishMessages(receipt.base.messages);await loadConversation(scope,true);return receipt.appliedReply;
      }
      const data = await runChat(receipt!.text, { source: options?.source??'voice',signal,voiceReceipt:receipt,onCommittedReply:options?.onCommittedReply,onConsultationReply:options?.onConsultationReply });
      return data.spokenReply || data.reply || 'No reply was returned.';
      }finally{voiceCallControllers.current.delete(owned);if(!chatRequest.current&&![...voiceCallControllers.current.values()].includes('typed'))setChatLoading(false);}
    },
    [runChat,call,loadConversation,publishMessages],
  );

  const submitTyped = useCallback(() => {
    const text = input.trim();
    if (!text) return;
    setInput('');setTab('search');
    // Typing after unfinished spoken words continues the same accepted work;
    // it must not orphan that budget/date fragment or leave voice stuck.
    const owned=new AbortController();voiceCallControllers.current.set(owned,'typed');setChatLoading(true);
    void (async()=>{
      if(bootstrap.current)await waitForConversation(bootstrap.current,owned.signal);
      if(conversationTransition.current)await waitForConversation(conversationTransition.current,owned.signal);
      const recovery=conversationRecovery.current;
      if(recovery)await waitForConversation(recovery.failed?loadConversation(recovery.tripId):recovery.promise,owned.signal);
      owned.signal.throwIfAborted();
      const scope=conversationScope.current;
      if(consultationFirstAvailable.current||(voiceReceipt.current&&voiceReceipt.current.scope===scope)||unsavedVoice.current.some(v=>v.scope===scope))await handleVoiceTurn(text,{source:'typed',signal:owned.signal});
      else await runChat(text,{signal:owned.signal});
    })().catch(error=>{if(!owned.signal.aborted)setChatError(error instanceof Error?error.message:'The request failed.');}).finally(()=>{
      voiceCallControllers.current.delete(owned);
      if(!chatRequest.current&&![...voiceCallControllers.current.values()].includes('typed'))setChatLoading(false);
    });
  }, [input, runChat,handleVoiceTurn,loadConversation]);

  const retryLast = useCallback(() => {
    if(plannerView?.researchPending){researchAttempt.current=undefined;setResearchError(null);setResearchTick(t=>t+1);return;}
    const resume = plannerView?.canResumeItinerary === true;
    const voice=lastVoiceInput.current;
    if(!resume&&voice&&voice.scope===conversationScope.current){void handleVoiceTurn(voice.text,{turnId:voice.turnId}).catch(()=>undefined);return;}
    const text = resume ? acceptedConversation.current.messages.filter(m=>m.role==='user').at(-1)?.content : lastRequestRef.current;
    if (text)void runChat(text, { replaceLastUser: true, retryItinerary: resume }).catch(() => undefined);
  }, [plannerView, runChat,handleVoiceTurn]);

  const handleVoiceStop = useCallback(() => {
    voiceStopGeneration.current+=1;
    for(const [controller,source] of voiceCallControllers.current)if(source==='voice')controller.abort();
    const uncertain=new Set(lastVoiceAcceptance.current?.pending?lastVoiceAcceptance.current.fragmentIds:[]);
    unsavedVoice.current=unsavedVoice.current.filter(v=>v.source==='typed'||uncertain.has(v.turnId));
    if(lastVoiceInput.current&&!voiceReceipt.current&&!uncertain.has(lastVoiceInput.current.turnId))lastVoiceInput.current=null;
    cancelAdvisor();setResearchAnnouncement(null);
    setVoiceInterim(null);
    if (cancelChat(true)) {
      setChatLoading(false);
      setChatError(null);
      setStatusLine(null);
    }
  }, [cancelAdvisor,cancelChat]);

  /* ------------------------------- trip flow ------------------------------- */

  const tripComponentKeys = useMemo(
    () => (trip ? trip.components.map(componentKey) : []),
    [trip],
  );

  const addToTrip = useCallback(
    async (option: ScoredOption): Promise<TripWorkspace | null> => {
      const id = optionId(option);
      const sourceScope = conversationScope.current;
      const adopting = !sourceScope;
      if (adopting) { cancelChat(); conversationRevision.current += 1; setChatLoading(false); }
      setBusyOptionId(id); setTripError(null);
      const work = (async () => {
        const next = await call<TripWorkspace>('/api/trip', {
          method: 'POST', body: JSON.stringify({ add: option, status: 'selected', expectedVersion: trip?.version,
            tripId: conversationScope.current ?? response?.trip?.tripId ?? '' }),
        });
        if (conversationScope.current !== sourceScope) return next;
        setTrip(next);
        if (adopting) {
          conversationScope.current = next.tripId;
          acceptedConversation.current = { messages: [] };
          await loadConversation(next.tripId);
        }
        return next;
      })();
      if (adopting) conversationTransition.current = work;
      try { return await work; }
      catch (error) { setTripError(error instanceof Error ? error.message : 'The component could not be added.'); return null; }
      finally { if (conversationTransition.current === work) conversationTransition.current = null; setBusyOptionId(null); }
    },
    [call, cancelChat, loadConversation, response?.trip?.tripId, trip?.version],
  );

  const setComponentStatus = useCallback(
    async (componentId: string, status: TripComponent['status']) => {
      setTripBusy(true);
      setTripError(null);
      try {
        setTrip(
          await call<TripWorkspace>('/api/trip', {
            method: 'POST',
            body: JSON.stringify({ tripId: trip?.tripId, expectedVersion: trip?.version, status: { componentId, status } }),
          }),
        );
      } catch (error) {
        setTripError(error instanceof Error ? error.message : 'The status could not be changed.');
      } finally {
        setTripBusy(false);
      }
    },
    [call, trip?.tripId, trip?.version],
  );

  const removeComponent = useCallback(
    async (componentId: string) => {
      setTripBusy(true);
      setTripError(null);
      try {
        setTrip(
          await call<TripWorkspace>('/api/trip', {
            method: 'POST',
            body: JSON.stringify({ tripId: trip?.tripId, expectedVersion: trip?.version, remove: componentId }),
          }),
        );
      } catch (error) {
        setTripError(error instanceof Error ? error.message : 'The component could not be removed.');
      } finally {
        setTripBusy(false);
      }
    },
    [call, trip?.tripId, trip?.version],
  );

  // Open checkout directly from the click, then save the selected option and
  // handoff. Supplier confirmation is retrieved separately after checkout.
  const handleHandoff = useCallback(
    async (option: ScoredOption) => {
      try {
        const checkout = new URL(option.result.bookingUrl);
        if (checkout.protocol === 'https:' && !checkout.username && !checkout.password) window.open(checkout.href, '_blank', 'noopener,noreferrer');
      } catch { /* The saved trip still permits the traveler to inspect the option. */ }
      const key = optionId(option);
      const existing = trip?.components.find((component) => componentKey(component) === key);
      let workspace = trip;
      if (!existing) {
        workspace = await addToTrip(option);
        if (!workspace) return;
      }
      const component = workspace?.components.find(
        (candidate) => componentKey(candidate) === key,
      );
      if (!component) {
        setTripError(
          'The option was not found in the trip after it was added, so no handoff was recorded.',
        );
        setTab('search');
        return;
      }
      setTripBusy(true);
      setTripError(null);
      try {
        setTrip(
          await call<TripWorkspace>('/api/trip', {
            method: 'POST',
            body: JSON.stringify({
              handoff: {
                componentId: component.componentId,
                actionType: option.result.bookingActionType,
              },
              tripId: workspace?.tripId,
              expectedVersion: workspace?.version,
            }),
          }),
        );
        setTab('search');
        requestAnimationFrame(()=>{const panel=document.getElementById('saved-trip') as HTMLDetailsElement|null;if(panel){panel.open=true;panel.scrollIntoView({behavior:'smooth',block:'nearest'});}});
      } catch (error) {
        setTripError(error instanceof Error ? error.message : 'The supplier handoff could not be recorded.');
      } finally {
        setTripBusy(false);
      }
    },
    [addToTrip, setComponentStatus, trip],
  );

  const verifyBooking = useCallback(async (componentId: string, reference: string) => {
    if (!trip) return;
    setTripBusy(true); setTripError(null);
    try {
      const saved = await call<TripWorkspace>('/api/trip', { method: 'POST', body: JSON.stringify({
        tripId: trip.tripId, expectedVersion: trip.version, reportBooking: { componentId, reference },
      }) });
      setTrip(saved);
      const checked = await call<TripWorkspace>('/api/trip', { method: 'POST', body: JSON.stringify({
        tripId: saved.tripId, expectedVersion: saved.version, verifyBooking: { componentId },
      }) });
      setTrip(checked);
    } catch (error) { setTripError(error instanceof Error ? error.message : 'The booking reference could not be checked.'); }
    finally { setTripBusy(false); }
  }, [call, trip]);

  /* ------------------------------ memory flow ------------------------------ */

  const patchProfile = useCallback(
    async (patch: Partial<TravelerProfile>) => {
      setProfileBusy(true);
      setProfileError(null);
      try {
        setProfile(
          await call<TravelerProfile>('/api/memory', {
            method: 'POST',
            body: JSON.stringify({ patch, replaceFields: true, expectedVersion: profile?.storageVersion }),
          }),
        );
      } catch (error) {
        setProfileError(error instanceof Error ? error.message : 'The profile could not be saved.');
      } finally {
        setProfileBusy(false);
      }
    },
    [call, profile?.storageVersion],
  );

  const decideConsent = useCallback(
    async (field: string, decision: 'confirm' | 'reject', value: string) => {
      setProfileBusy(true);
      setProfileError(null);
      try {
        setProfile(
          await call<TravelerProfile>('/api/memory', {
            method: 'POST',
            body: JSON.stringify({ consent: { field, decision, value }, expectedVersion: profile?.storageVersion }),
          }),
        );
      } catch (error) {
        setProfileError(
          error instanceof Error ? error.message : 'The consent decision could not be saved.',
        );
      } finally {
        setProfileBusy(false);
      }
    },
    [call, profile?.storageVersion],
  );

  const disableMemory = useCallback(async () => {
    setProfileBusy(true);
    setProfileError(null);
    try {
      setProfile(
        await call<TravelerProfile>('/api/memory', {
          method: 'POST',
          body: JSON.stringify({ disable: true, expectedVersion: profile?.storageVersion }),
        }),
      );
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : 'Memory could not be disabled.');
    } finally {
      setProfileBusy(false);
    }
  }, [call, profile?.storageVersion]);

  const eraseMemory = useCallback(async () => {
    cancelChat(); conversationRevision.current += 1;
    setProfileBusy(true); setProfileError(null);
    try {
      setProfile(await call<TravelerProfile>('/api/memory', { method: 'POST', body: JSON.stringify({ deleteAll: true, expectedVersion: profile?.storageVersion }) }));
      acceptedConversation.current = { messages: [] };
      conversationRecovery.current = { tripId: conversationScope.current, promise: Promise.resolve(), failed: false };
      publishMessages([]); setResponse(null); setPlannerView(null); setChatError(null); setChatLoading(false); setCompareIds([]);
    } catch (error) { setProfileError(error instanceof Error ? error.message : 'Saved preferences could not be erased.'); }
    finally { setProfileBusy(false); }
  }, [call, cancelChat, profile?.storageVersion, publishMessages]);

  // The export file is built in the browser and saved locally. Nothing leaves
  // the loopback address.
  const exportMemory = useCallback(async () => {
    setProfileBusy(true);
    setProfileError(null);
    try {
      const data = await call<TravelerProfile>('/api/memory', {
        method: 'POST',
        body: JSON.stringify({ export: true }),
      });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `busola-sandbox-profile-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : 'The profile could not be exported.');
    } finally {
      setProfileBusy(false);
    }
  }, [call, profile?.storageVersion]);

  /* ------------------------------ monitor flow ----------------------------- */

  const createMonitor = useCallback(
    async (draft: MonitorDraft) => {
      setMonitorBusy(true);
      setMonitorError(null);
      try {
        const data = await call<MonitorSubscription[]>('/api/monitor', {
          method: 'POST',
          body: JSON.stringify({ create: draft }),
        });
        setMonitors(Array.isArray(data) ? data : []);
      } catch (error) {
        setMonitorError(
          error instanceof Error ? error.message : 'The monitor could not be created.',
        );
      } finally {
        setMonitorBusy(false);
      }
    },
    [call],
  );

  const runMonitorCheck = useCallback(async () => {
    setMonitorBusy(true);
    setMonitorError(null);
    try {
      const data = await call<MonitorSubscription[]>('/api/monitor', {
        method: 'POST',
        body: JSON.stringify({ check: true }),
      });
      setMonitors(Array.isArray(data) ? data : []);
    } catch (error) {
      setMonitorError(error instanceof Error ? error.message : 'The check could not be run.');
    } finally {
      setMonitorBusy(false);
    }
  }, [call]);

  /* ------------------------------- admin flow ------------------------------ */

  const updateConfig = useCallback(
    async (patch: Partial<AdminConfig>) => {
      const optimistic = config ? { ...config, ...patch } : null;
      if (optimistic) setConfig(optimistic);
      setConfigBusy(true);
      setConfigError(null);
      try {
        setConfig(
          await call<AdminConfig>('/api/admin', {
            method: 'POST',
            body: JSON.stringify(patch),
          }),
        );
      } catch (error) {
        setConfigError(
          error instanceof Error ? error.message : 'The configuration could not be saved.',
        );
        await loadConfig();
      } finally {
        setConfigBusy(false);
      }
    },
    [call, config, loadConfig],
  );

  /* ------------------------------- comparison ------------------------------ */

  const options = response?.options ?? [];
  const compareOptions = useMemo(
    () => options.filter((option) => compareIds.includes(optionId(option))),
    [options, compareIds],
  );

  const toggleCompare = useCallback((option: ScoredOption) => {
    const id = optionId(option);
    setCompareIds((prior) =>
      prior.includes(id) ? prior.filter((item) => item !== id) : [...prior, id].slice(-4),
    );
  }, []);

  const handoffEvents: BookingHandoffEvent[] = useMemo(
    () => (trip ? trip.bookingEvents : []),
    [trip],
  );

  const partialFailure = Boolean(response?.activeAgents.some((agent) => agent.error));

  return (
    <main className="bu-shell">
      <header className="bu-masthead">
        <div>
          <p className="bu-wordmark">
            Busola <span>Sandbox</span>
          </p>
          <p className="bu-tagline">
            Plan your trip, compare sourced options, and book with the supplier. Keep your itinerary and confirmations together.
          </p>
        </div>
        <div className="bu-badge-row">
          <span className="bu-badge bu-badge-mock">Checkout with the supplier</span>
          {response ? (
            <span className="bu-badge bu-num">
              {`${response.dataModeSummary.mock} mock, ${response.dataModeSummary.live} live`}
            </span>
          ) : null}
        </div>
      </header>

      <nav className="bu-tabs" role="tablist" aria-label="Sandbox sections">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={`tab-${item.key}`}
            aria-selected={tab === item.key}
            aria-controls={`panel-${item.key}`}
            className="bu-tab"
            onClick={() => setTab(item.key)}
          >
            {item.label}
            {item.key === 'alerts' && monitors.length ? (
              <span className="bu-tab-count">{monitors.length}</span>
            ) : null}
            {item.key === 'search' && options.length ? (
              <span className="bu-tab-count">{options.length}</span>
            ) : null}
          </button>
        ))}
      </nav>

      {tab === 'search' ? (
        <div role="tabpanel" id="panel-search" aria-labelledby="tab-search">
          <DestinationExperience brief={plannerView?.brief} />
          <div className="bu-grid-main">
            <div className="bu-stack">
              {researchStage?<p role="status" className="bu-note bu-note-info">{researchStage} · You can keep talking.</p>:null}
              <TripDetailsPanel brief={plannerView?.brief} onCorrect={setInput} />
              <ConversationPanel
                messages={messages}
                input={input}
                onInputChange={setInput}
                onSubmit={submitTyped}
                loading={chatLoading}
                error={chatError??researchError}
                clarifyingQuestions={response?.clarifyingQuestions ?? []}
                suggestions={STARTERS}
                onUseSuggestion={(text) => setInput(text)}
                onRetry={lastRequestRef.current || plannerView?.canResumeItinerary ? retryLast : undefined}
                canResumeItinerary={(plannerView?.canResumeItinerary||Boolean(plannerView?.researchPending&&researchError))&&!chatLoading}
                onClear={() => {
                  for(const controller of voiceCallControllers.current.keys())controller.abort();
                  voiceStopGeneration.current+=1;
                  cancelSpeculationRef.current();cancelAdvisor();pendingResearchCompletion.current=null;researchRequest.current?.abort();researchRequest.current=null;researchAttempt.current=undefined;teamRequest.current=null;setTravelTeam(null);setResearchStage(null);setResearchAnnouncement(null);
                  cancelChat();
                  conversationRevision.current += 1;
                  setPlannerView(null);
                  acceptedConversation.current = { messages: [] };
                  lastRequestRef.current = '';
                  setChatLoading(false);
                  setStatusLine(null);setPendingClarification(null);
                  setVoiceInterim(null);
                  publishMessages([]);
                  setResponse(null);
                  setChatError(null);
                  setCompareIds([]);
                  const clearing = { tripId: conversationScope.current, promise: Promise.resolve(), failed: false };
                  conversationRecovery.current = clearing;
                  const clearingScope=conversationScope.current;
                  clearing.promise = voiceAcceptance.current.catch(()=>{}).then(()=>call(clearingScope ? `/api/chat?tripId=${encodeURIComponent(clearingScope)}` : '/api/chat', { method: 'DELETE' })).then(()=>{voiceReceipt.current=null;lastVoiceInput.current=null;lastVoiceAcceptance.current=null;unsavedVoice.current=[];});
                  void clearing.promise.catch(error => { clearing.failed = true; setChatError(`The saved conversation could not be cleared: ${error.message}`); });
                }}
                statusLine={statusLine}
                voiceInterim={voiceInterim}
              />

              {pendingClarification&&<p role="note" className="bu-sub">Still needed for your trip: {pendingClarification}</p>}
              {travelTeam&&(!plannerView||travelTeamScope(travelTeam.brief)===travelTeamScope(plannerView.brief))&&<TravelTeamPanel update={travelTeam} showOptions={!plannerView?.plan?.complete}/> }
              {plannerView && <TripPlannerPanel view={plannerView} />}
              <ConciergeSuggestions guidance={response?.conciergeGuidance} busy={chatLoading} onExplore={text => { setTab('search'); void (consultationFirstAvailable.current?handleVoiceTurn(text,{source:'typed'}):runChat(text)).catch(() => undefined); }} />

              <AgentStrip
                agents={response?.activeAgents ?? []}
                pending={chatLoading ? pendingAgents : []}
                loading={chatLoading||Boolean(researchStage)}
                activityLabel={researchStage||statusLine}
                totalMs={response?.timing.totalMs ?? null}
                phases={response?.timing.phases ?? null}
                dataModeSummary={response?.dataModeSummary ?? null}
              />

              {!plannerView && <>
               {compareIds.length?<div className="bu-btn-row"><button type="button" className="bu-btn bu-btn-sm" onClick={()=>setCompareOpen(true)}>Compare {compareIds.length} selected</button><button type="button" className="bu-btn bu-btn-sm bu-btn-quiet" onClick={()=>setCompareIds([])}>Clear selection</button></div>:null}
               <TravelOptionsView options={options} compareIds={compareIds} onToggleCompare={toggleCompare} onAddToTrip={addToTrip} onHandoff={handleHandoff} tripComponentKeys={tripComponentKeys} busyId={busyOptionId} loading={chatLoading} partialFailure={partialFailure}/>
              </>}
            </div>

            <div className="bu-stack">
              {PUBLIC_PREVIEW && !PUBLIC_VOICE ? (
                <section className="bu-card" aria-label="Voice and avatar preview">
                  <div className="bu-card-head">
                    <div>
                      <p className="bu-eyebrow">Voice and avatar</p>
                      <h2 className="bu-h">Meet Busola</h2>
                    </div>
                    <span className="bu-badge">Local preview only</span>
                  </div>
                  <div className="bu-avatar-frame" style={{ marginBlockStart: 12 }}>
                    <div className="bu-avatar-stage">
                      <img
                        className="bu-avatar-poster"
                        src="/busola-avatar-travel-concierge-v3.png"
                        style={{ objectPosition: 'center 10%' }}
                        alt="Busola travel concierge"
                      />
                    </div>
                  </div>
                  <p className="bu-note bu-note-info" style={{ marginBlockStart: 12 }}>
                    Voice and avatar controls stay on the local sandbox because they use metered
                    provider sessions. Typed conversation is available here in the public preview.
                  </p>
                </section>
              ) : (
                <VoiceAvatarPanel onSpeculate={handleSpeculate} announcement={researchAnnouncement}
                  onVoiceTurn={handleVoiceTurn}
                  greeting="Hi, I’m Busola, your travel adviser. What sort of trip do you have in mind?"
                  onVoiceStop={handleVoiceStop}
                  onInterim={setVoiceInterim}
                  onEngagementReadyChange={handleEngagementReady}
                />
              )}

              <CammyDemoChannels tripId={conversationScope.current} onVoiceTurn={handleVoiceTurn} onStop={handleVoiceStop} latestReply={messages.filter(m=>m.role==='assistant').at(-1)?.content??''} />
              <section className="bu-card bu-card-meta" aria-label="Sandbox limits">
                <h2 className="bu-h">Sandbox limits</h2>
                <ul className="bu-bullets bu-mt-md">
                  <li>{SANDBOX_NOTICE}</li>
                  <li>Published online prices carry a source and conditions. Confirm final rates and availability with the supplier.</li>
                  <li>Tripadvisor and Foursquare signals are shown apart, never averaged.</li>
                  <li>Complete checkout with the supplier. Busola keeps your trip and can retrieve confirmation from connected suppliers.</li>
                  <li>Destination photos are sourced from Wikimedia with credits. No remote fonts or analytics scripts are loaded.</li>
                </ul>
              </section>

              {response && !PUBLIC_PREVIEW ? (
                <section className="bu-card bu-card-meta" aria-label="Parsed request">
                  <h2 className="bu-h">Parsed request</h2>
                  <dl className="bu-kv bu-mt-md">
                    <dt>Destination</dt>
                    <dd>{response.intent.destination || 'Not parsed'}</dd>
                    <dt>Origin</dt>
                    <dd>{response.intent.origin || 'Not parsed'}</dd>
                    <dt>Dates</dt>
                    <dd className="bu-num">
                      {response.intent.startDate || 'Not parsed'} to{' '}
                      {response.intent.endDate || 'Not parsed'}
                    </dd>
                    <dt>Travelers</dt>
                    <dd className="bu-num">{response.intent.travelerCount}</dd>
                    <dt>Categories</dt>
                    <dd>
                      {response.intent.categories.length
                        ? response.intent.categories
                            .map((category) => CATEGORY_TEXT[category])
                            .join(', ')
                        : 'Not parsed'}
                    </dd>
                    <dt>Confidence</dt>
                    <dd>{response.intent.confidence}</dd>
                  </dl>
                  {response.intent.missing.length ? (
                    <p className="bu-note bu-note-warn bu-mt-md">
                      Missing for a complete search:{' '}
                      {response.intent.missing.join(', ')}.
                    </p>
                  ) : null}
                  <p className="bu-xs bu-muted bu-mt-md">
                    Request id <span className="bu-mono">{response.requestId}</span>
                  </p>
                </section>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'search' ? (
        <details id="saved-trip" className="bu-card bu-mt-md">
          <summary className="bu-h">Your saved trip{trip?.components.length ? ` · ${trip.components.length} choices` : ''}</summary>
          <div className="bu-stack bu-mt-md">
          <LivingTripControls trip={trip} request={call} onChange={chooseTrip} disabled={tripBusy || tripLoading} />
          <TripWorkspacePanel
            trip={trip}
            loading={tripLoading}
            error={tripError}
            onSetStatus={(componentId, status) => void setComponentStatus(componentId, status)}
            onRemove={(componentId) => void removeComponent(componentId)}
            onVerifyBooking={(componentId, reference) => void verifyBooking(componentId, reference)}
            onRefresh={() => void loadTrip().then(next => { if (next !== undefined) chooseTrip(next); })}
            busy={tripBusy}
          />
          </div>
        </details>
      ) : null}

      {tab === 'search' ? (
        <details className="bu-card bu-mt-md">
          <summary className="bu-h">What Busola remembers about you</summary>
          <MemoryCenter
            profile={profile}
            loading={profileLoading}
            error={profileError}
            memoryUsed={response?.memoryUsed ?? []}
            onPatch={(patch) => void patchProfile(patch)}
            onConsent={(field, decision, value) => void decideConsent(field, decision, value)}
            onDisable={() => void disableMemory()}
            onErase={() => void eraseMemory()}
            onExport={() => void exportMemory()}
            onRefresh={() => void loadProfile()}
            busy={profileBusy}
          />
        </details>
      ) : null}

      {!PUBLIC_PREVIEW && tab === 'alerts' ? (
        <div role="tabpanel" id="panel-alerts" aria-labelledby="tab-alerts">
          <AlertsCenter
            monitors={monitors}
            loading={monitorLoading}
            error={monitorError}
            onRefresh={() => void loadMonitors()}
            onCheck={() => void runMonitorCheck()}
            onCreate={(draft) => void createMonitor(draft)}
            busy={monitorBusy}
            trip={trip}
            options={options}
          />
        </div>
      ) : null}

      {!PUBLIC_PREVIEW && tab === 'admin' ? (
        <div role="tabpanel" id="panel-admin" aria-labelledby="tab-admin">
          <AdminPanel
            config={config}
            loading={configLoading}
            error={configError}
            onUpdate={(patch) => void updateConfig(patch)}
            onRefresh={() => void loadConfig()}
            busy={configBusy}
            health={health}
            errorLog={errorLog}
            handoffEvents={handoffEvents}
            onClearErrorLog={() => setErrorLog([])}
          />
        </div>
      ) : null}

      <CompareDrawer
        open={compareOpen}
        options={compareOptions}
        onClose={() => setCompareOpen(false)}
        onRemove={(id) => setCompareIds((prior) => prior.filter((item) => item !== id))}
        onClear={() => setCompareIds([])}
        onAddToTrip={PUBLIC_PREVIEW ? undefined : (option) => void addToTrip(option)}
        onHandoff={PUBLIC_PREVIEW ? undefined : (option) => void handleHandoff(option)}
        busyId={busyOptionId}
      />
    </main>
  );
}
