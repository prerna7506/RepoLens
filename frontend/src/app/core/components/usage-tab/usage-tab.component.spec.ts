import { ComponentFixture, TestBed } from '@angular/core/testing';

import { UsageTabComponent } from './usage-tab.component';

describe('UsageTabComponent', () => {
  let component: UsageTabComponent;
  let fixture: ComponentFixture<UsageTabComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [UsageTabComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(UsageTabComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
