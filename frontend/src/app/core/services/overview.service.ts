import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Citation } from './query.service';

export interface TourStop {
  file: string;
  startLine: number;
  endLine: number;
  reason: string;
}

export interface OverviewContent {
  summary: { text: string; citations: Citation[] };
  techStack: { name: string; citations: Citation[] }[];
  architecture: {
    overview: string;
    citations: Citation[];
    components: { name: string; description: string; citations: Citation[] }[];
  };
  flows: {
    title: string;
    description: string;
    steps: { text: string; citations: Citation[] }[];
  }[];
  startHere: TourStop[];
  suggestedQuestions: string[];
}

export interface OverviewResponse {
  status: 'none' | 'pending' | 'running' | 'completed' | 'failed';
  error: string | null;
  progress: { phase: string; findings: number } | null;
  overview: OverviewContent | null;
  commit: string | null;
  outdated: boolean;
}

@Injectable({ providedIn: 'root' })
export class OverviewService {
  private http = inject(HttpClient);

  get(repoId: string): Observable<OverviewResponse> {
    return this.http.get<OverviewResponse>(`/api/repos/${repoId}/overview`);
  }

  request(repoId: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`/api/repos/${repoId}/overview`, {});
  }
}
