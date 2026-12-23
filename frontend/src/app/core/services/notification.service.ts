import { Injectable, computed, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, tap } from 'rxjs';

export interface RepoNotification {
  repo_id: string;
  github_url: string;
  commit_count: number | null;
  found_at: string;
  read_at: string | null;
}

export interface UpdateDetails {
  total_commits: number;
  compare_url: string;
  commits: { sha: string; message: string; author: string; date: string }[];
  files: { path: string; status: string; additions: number; deletions: number }[];
}

@Injectable({ providedIn: 'root' })
export class NotificationService {
  readonly items = signal<RepoNotification[]>([]);
  readonly unread = computed(() => this.items().filter((n) => !n.read_at).length);
  readonly enabled = signal(true);

  constructor(private http: HttpClient) {
    if (typeof localStorage !== 'undefined') {
      this.enabled.set(localStorage.getItem('notifications') !== 'off');
    }
  }

  setEnabled(on: boolean) {
    this.enabled.set(on);
    localStorage.setItem('notifications', on ? 'on' : 'off');
  }

  refresh() {
    this.http.get<{ notifications: RepoNotification[] }>('/api/notifications').subscribe({
      next: (res) => this.items.set(res.notifications),
      error: () => {}, // keep the old list; the next refresh tries again
    });
  }

  open(repoId: string): Observable<UpdateDetails> {
    this.items.update((list) =>
      list.map((n) => (n.repo_id === repoId ? { ...n, read_at: n.read_at ?? 'now' } : n)),
    );
    return this.http.get<UpdateDetails>(`/api/notifications/${repoId}`);
  }

  dismiss(repoId: string): Observable<unknown> {
    return this.http
      .post(`/api/notifications/${repoId}/dismiss`, {})
      .pipe(tap(() => this.remove(repoId)));
  }

  updateRepo(repoId: string): Observable<unknown> {
    return this.http.post(`/api/repos/${repoId}/reindex`, {}).pipe(tap(() => this.remove(repoId)));
  }

  private remove(repoId: string) {
    this.items.update((list) => list.filter((n) => n.repo_id !== repoId));
  }
}
