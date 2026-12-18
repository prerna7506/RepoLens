import { Component, OnInit, OnChanges, SimpleChanges, Input, Output, EventEmitter, Inject, PLATFORM_ID, ChangeDetectorRef } from '@angular/core';
import { isPlatformBrowser, DatePipe} from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Citation } from '../../services/query.service';

interface HistoryItem {
  id: string;
  question: string;
  answer: string;
  sources: Citation[];
  created_at: string;
}

@Component({
  selector: 'app-query-history',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './query-history.component.html',
  styleUrl: './query-history.component.css'
})
export class QueryHistoryComponent implements OnInit, OnChanges {
  @Input() repoId = '';
  @Output() historyItemSelected = new EventEmitter<HistoryItem>();

  history: HistoryItem[] = [];

  constructor(
    private http: HttpClient,
    private cdr: ChangeDetectorRef,
    @Inject(PLATFORM_ID) private platformId: Object
  ) {}

  ngOnInit() {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.repoId) {
      this.loadHistory();
    }
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['repoId'] && this.repoId && isPlatformBrowser(this.platformId)) {
      this.loadHistory();
    }
  }

  loadHistory() {
    this.http.get<{ queries: HistoryItem[] }>(
      `/api/query/${this.repoId}/history`
    ).subscribe({
      next: (res) => {
        this.history = this.dedupe(res.queries || []);
        this.cdr.detectChanges();
      },
      error: () => {
        this.history = [];
        this.cdr.detectChanges();
      }
    });
  }

  select(item: HistoryItem) {
    this.historyItemSelected.emit(item);
  }

  dateOnly(dateStr: string): string {
    return new Date(dateStr).toISOString().split('T')[0];
  }

  private dedupe(items: HistoryItem[]): HistoryItem[] {
    const seen = new Set<string>();
    const result: HistoryItem[] = [];

    for (const item of items) {
      const bucket = new Date(item.created_at);
      bucket.setSeconds(0, 0);
      const key = `${item.question.trim().toLowerCase()}|${bucket.toISOString()}`;

      if (!seen.has(key)) {
        seen.add(key);
        result.push(item);
      }
    }
    return result;
  }
}