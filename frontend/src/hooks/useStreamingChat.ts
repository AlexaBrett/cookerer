import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';

export interface StreamHandlers {
  onStart?: (userMessage: ChatMessageOut, summary: ChatContextSummary) => void;
  onStatus?: (status: string | null) => void;
  onToken: (token: string) => void;
  onDone: (assistantMessage: ChatMessageOut) => void;
  onError: (err: string) => void;
}

export function useStreamingChat() {
  const [messages, setMessages] = useState<ChatMessageOut[]>([]);
  const [contextSummary, setContextSummary] = useState<ChatContextSummary | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const messagesRef = useRef<ChatMessageOut[]>([]);
  messagesRef.current = messages;
  const isStreamingRef = useRef(false);
  isStreamingRef.current = isStreaming;
  const abortRef = useRef<AbortController | null>(null);
  const optimisticSeqRef = useRef(0);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    isStreamingRef.current = false;
    setIsStreaming(false);
    setStreamingText('');
    setStreamingStatus(null);
  }, []);

  const reset = useCallback(() => {
    abort();
    setMessages([]);
    setContextSummary(null);
    setError(null);
  }, [abort]);

  useEffect(() => () => { abortRef.current?.abort(); abortRef.current = null; }, []);

  const sendTurn = useCallback(
    async (
      recipeId: string,
      versionId: string,
      message: string,
      streamFn: (handlers: StreamHandlers, signal: AbortSignal) => Promise<void>,
      onAssistantDone?: (msg: ChatMessageOut, userMsg?: ChatMessageOut, summary?: ChatContextSummary) => void
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setError(null);
      isStreamingRef.current = true;
      setIsStreaming(true);
      setStreamingText('');
      setStreamingStatus(null);

      const optimisticId = `temp-${Date.now()}-${++optimisticSeqRef.current}`;
      setMessages((prev) => [
        ...prev,
        {
          id: optimisticId,
          recipe_id: recipeId,
          version_id: versionId,
          role: 'user',
          content: message,
          model_used: '',
          created_at: new Date().toISOString(),
        },
      ]);
      let confirmed = false;
      let confirmedUserMsg: ChatMessageOut | undefined;
      let confirmedSummary: ChatContextSummary | undefined;

      try {
        await streamFn(
          {
            onStart: (userMsg, summary) => {
              if (controller.signal.aborted) return;
              confirmed = true;
              confirmedUserMsg = userMsg;
              confirmedSummary = summary;
              setContextSummary(summary);
              setMessages((prev) => prev.map((m) => (m.id === optimisticId ? userMsg : m)));
            },
            onStatus: (status) => !controller.signal.aborted && setStreamingStatus(status),
            onToken: (tok) => {
              if (controller.signal.aborted) return;
              setStreamingStatus(null);
              setStreamingText((prev) => prev + tok);
            },
            onDone: (assistantMsg) => {
              if (controller.signal.aborted) return;
              setMessages((prev) => [...prev, assistantMsg]);
              onAssistantDone?.(assistantMsg, confirmedUserMsg, confirmedSummary);
            },
            onError: (errText) => {
              if (controller.signal.aborted) return;
              if (!confirmed) setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
              setError(errText);
            },
          },
          controller.signal
        );
      } finally {
        if (!confirmed) {
          setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
        }
        if (abortRef.current === controller) {
          isStreamingRef.current = false;
          setIsStreaming(false);
          setStreamingText('');
          setStreamingStatus(null);
        }
      }
    },
    []
  );

  return {
    messages,
    messagesRef,
    setMessages,
    contextSummary,
    setContextSummary,
    streamingText,
    streamingStatus,
    isStreaming,
    isStreamingRef,
    error,
    setError,
    abort,
    reset,
    sendTurn,
  };
}
