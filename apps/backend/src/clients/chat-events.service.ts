import { Injectable } from '@nestjs/common';
import { Observable, Subject, interval, merge } from 'rxjs';
import { map, startWith, takeUntil } from 'rxjs/operators';
import { getRequestContext } from '../common/logging/request-context';

export interface ChatRealtimeEvent {
  type: 'message:new' | 'message:status' | 'chat:updated' | 'consent:updated' | 'ping';
  reqId?: string;
  clientId?: string;
  clientMessageId?: string;
  wamid?: string;
  status?: string;
  timestamp?: string;
  errorCode?: string;
  errorMessage?: string;
  communicationConsent?: string;
  message?: any;
}

@Injectable()
export class ChatEventsService {
  private readonly subject = new Subject<ChatRealtimeEvent>();
  private readonly destroy$ = new Subject<void>();

  emit(event: ChatRealtimeEvent) {
    const reqId = event.reqId ?? getRequestContext()?.reqId;
    this.subject.next(reqId ? { ...event, reqId } : event);
  }

  stream(): Observable<{ data: ChatRealtimeEvent }> {
    const heartbeat$ = interval(20_000).pipe(
      startWith(-1),
      map(() => ({ data: { type: 'ping' as const } })),
      takeUntil(this.destroy$),
    );
    const events$ = this.subject.asObservable().pipe(map((data) => ({ data })));
    return merge(events$, heartbeat$);
  }

  closeAll(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.subject.complete();
  }
}
