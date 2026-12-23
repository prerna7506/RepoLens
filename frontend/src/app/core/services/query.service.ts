import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { timeout } from 'rxjs/operators';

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

@Injectable({ providedIn: 'root' })
export class QueryService {
  constructor(private http: HttpClient) {}

  ask(question: string, repoId: string): Observable<QueryResponse> {
    return this.http.post<QueryResponse>('/api/query', {
      question,
      repo_id: repoId
    }).pipe(
      timeout(300000) 
    );
  }

  verify(queryId: string): Observable<Verification> {
    return this.http.post<Verification>(`/api/query/${queryId}/verify`, {});
  }

  getUsage(): Observable<TokenUsage> {
    return this.http.get<TokenUsage>('/api/query/usage');
  }

  getHistory(repoId: string): Observable<{ queries: QueryHistory[] }> {
    return this.http.get<{ queries: QueryHistory[] }>(
      `/api/query/${repoId}/history`
    );
  }

  getFileContent(repoId: string, path: string): Observable<{ content: string }> {
    return this.http.get<{ content: string }>(
      `/api/repos/${repoId}/files/content`,
      { params: { path } }
    );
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