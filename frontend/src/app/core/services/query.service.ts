import { Injectable } from '@angular/core';
import {
  HttpClient,
  HttpDownloadProgressEvent,
  HttpErrorResponse,
  HttpEventType,
} from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { catchError, concatMap, timeout } from 'rxjs/operators';

export interface Citation {
  file: string;
  startLine: number;
  endLine: number;
  summary: string;
  verified?: boolean;
}

export interface Verification {
  supported: number;
  total: number;
  claims: { claim: string; verdict: 'supported' | 'partly' | 'unsupported'; reason: string }[];
}

export interface TokenUsage {
  used: number;
  overview: number;
  limit: number;
  resetsAt: string;
}

export interface QueryResponse {
  id: string;
  answer: string;
  citations: Citation[];
}

export interface QueryHistory {
  id: string;
  question: string;
  answer: string;
  sources: Citation[];
  created_at: string;
}

export interface AnswerEvent {
  text?: string;
  done?: QueryResponse;
  error?: string;
}

@Injectable({ providedIn: 'root' })
export class QueryService {
  constructor(private http: HttpClient) {}

  ask(question: string, repoId: string, previousIds: string[]): Observable<AnswerEvent> {
    let read = 0;
    return this.http
      .post(
        '/api/query',
        { question, repo_id: repoId, previous_ids: previousIds },
        { observe: 'events', reportProgress: true, responseType: 'text' },
      )
      .pipe(
        timeout(300000),
        concatMap((event) => {
          let received = '';
          if (event.type === HttpEventType.DownloadProgress) {
            received = (event as HttpDownloadProgressEvent).partialText ?? '';
          } else if (event.type === HttpEventType.Response) {
            received = event.body ?? '';
          }
          const end = received.lastIndexOf('\n') + 1; // the last line may be incomplete
          if (end <= read) return [];
          const lines = received.slice(read, end).trim().split('\n');
          read = end;
          return lines.map((line) => JSON.parse(line) as AnswerEvent);
        }),
        catchError((err) => throwError(() => this.withJsonError(err))),
      );
  }

  private withJsonError(err: unknown) {
    if (!(err instanceof HttpErrorResponse) || typeof err.error !== 'string') return err;
    try {
      return { status: err.status, error: JSON.parse(err.error) };
    } catch {
      return err;
    }
  }

  verify(queryId: string): Observable<Verification> {
    return this.http.post<Verification>(`/api/query/${queryId}/verify`, {});
  }

  getUsage(): Observable<TokenUsage> {
    return this.http.get<TokenUsage>('/api/query/usage');
  }

  getHistory(repoId: string): Observable<{ queries: QueryHistory[] }> {
    return this.http.get<{ queries: QueryHistory[] }>(`/api/query/${repoId}/history`);
  }

  getFileContent(repoId: string, path: string): Observable<{ content: string }> {
    return this.http.get<{ content: string }>(`/api/repos/${repoId}/files/content`, {
      params: { path },
    });
  }

  getAllHistory(): Observable<{ queries: QueryHistory[] }> {
    return this.http.get<{ queries: QueryHistory[] }>('/api/query/history');
  }

  getStats(): Observable<{ totalQueries: number }> {
    return this.http.get<{ totalQueries: number }>('/api/query/stats');
  }

  getUsageHistory(): Observable<{ days: { day: string; tokens: number }[] }> {
    return this.http.get<{ days: { day: string; tokens: number }[] }>('/api/query/usage/history');
  }
}
