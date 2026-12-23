import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { forkJoin } from 'rxjs';
import { QueryService, TokenUsage } from '../../services/query.service';

@Component({
  selector: 'app-usage-tab',
  imports: [DatePipe, DecimalPipe],
  templateUrl: './usage-tab.component.html',
  styleUrl: './usage-tab.component.css',
})
export class UsageTabComponent implements OnInit {
  private queries = inject(QueryService);

  usage = signal<TokenUsage | null>(null);
  days = signal<{ day: string; tokens: number }[]>([]);
  questions = signal(0);
  error = signal(false);
  busiest = computed(() => Math.max(...this.days().map((d) => d.tokens), 1));

  // Keep in step with rateLimit(...) in routes/query.js and routes/repos.js
  limits = [
    { name: 'Questions', value: '20 per hour' },
    { name: 'Answer checks', value: '20 per hour' },
    { name: 'Repositories added or re-indexed', value: '10 per hour' },
    { name: 'Overviews you request', value: '5 per day' }
  ];

  ngOnInit() {
    this.load();
  }

  load() {
    this.error.set(false);
    forkJoin({
      usage: this.queries.getUsage(),
      history: this.queries.getUsageHistory(),
      stats: this.queries.getStats()
    }).subscribe({
      next: ({ usage, history, stats }) => {
        this.days.set(history.days);
        this.questions.set(stats.totalQueries);
        this.usage.set(usage);
      },
      error: () => this.error.set(true)
    });
  }

  percent(value: number, max: number): number {
    return Math.min(100, (value / max) * 100);
  }
}
