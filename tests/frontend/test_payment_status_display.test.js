const { paymentStatusContract } = require('../../src/static/js/frontend_testable_logic.js');

describe('payment status display', () => {
    const contract = paymentStatusContract();

    test('member payment view shows paid-until month instead of fee amount', () => {
        expect(contract.membershipRangeField).toBe('paid_until_month');
        expect(contract.performanceStatusField).toBe('performance_fees');
        expect(contract.hiddenAmountFields).toContain('membership_fee_amount');
        expect(contract.visibleAmountFields).toEqual(['performance_fee_amount']);
    });

    test('payment status detail exposes only the performance fee amount', () => {
        expect(contract.visibleStatusLabels).toEqual(expect.arrayContaining(['支払済み', '未払い']));
        expect(contract.hiddenAmountHelpers).toEqual(['orgMembershipFeeAmountLabel']);
        expect(contract.visibleAmountHelpers).toEqual(['yenAmountLabel']);
    });

    test('paid-until label shows Japanese year-month format with paid suffix', () => {
        expect(paymentStatusContract).toBeDefined();
        const { paymentPaymentRangeLabel } = require('../../src/static/js/frontend_testable_logic.js');
        expect(paymentPaymentRangeLabel({ paid_until_month: '2999-12' })).toBe('2999年12月まで支払済み');
    });

    test('paid-until label can include unpaid months summary', () => {
        const { paymentPaymentRangeLabel } = require('../../src/static/js/frontend_testable_logic.js');
        expect(paymentPaymentRangeLabel({ paid_until_month: '2000-01' })).toMatch(/^2000年01月まで支払済み（\d+ヶ月分未納）$/);
    });
});

test('renders amounts in member rows and preserves payment badges and overdue styling', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const payment = { member_id: 1, latest_payment_date: '2026-12-01', performance_fees: { 1: true } };
    const appState = {
        currentUserMemberId: 1, payments: [payment],
        performances: [
            { id: 1, title: '有料', performance_fee_amount: 5000 },
            { id: 2, title: 'ゼロ', performance_fee_amount: 0 },
            { id: 3, title: '空', performance_fee_amount: '' },
            { id: 4, title: '未定義' },
        ],
    };
    const sandbox = vm.createContext({ window: { portalRuntimeContext: { appState } } });
    for (const file of ['common_helpers/pure.js', 'payments.js']) {
        const source = path.resolve(__dirname, '../../src/static/js/modules', file);
        vm.runInContext(fs.readFileSync(source, 'utf8'), sandbox);
    }
    sandbox.currentUserMemberName = () => '団員';
    sandbox.paymentMemberForPayment = () => ({ id: 1 });
    sandbox.paymentAlertInfo = () => ({ duesOverdue: false, overduePerformanceIds: new Set(['2']) });
    sandbox.paymentStatusSummary = () => ({ duesLabel: '2026年12月まで支払済み', duesRemaining: 0, latestPaymentDate: '2026-12-01', unpaidPerformanceTitles: ['ゼロ', '空', '未定義'] });
    sandbox.paymentChargeablePerformanceIdsForMember = () => new Set(['1', '2', '3', '4']);

    const member = sandbox.memberPaymentStatusHtml();
    expect(member).toContain('2026年12月まで支払済み');
    expect(member).toContain('<span class="">有料</span> 5,000円: <span class="badge text-bg-success">支払済み</span>');
    expect(member).toContain('<span class="payment-overdue">ゼロ</span> 金額未設定: <span class="badge text-bg-secondary">未払い</span><span class="payment-overdue ms-2">滞納</span>');
    for (const title of ['空', '未定義']) {
        expect(member).toContain('<span class="">' + title + '</span> 金額未設定: <span class="badge text-bg-secondary">未払い</span>');
    }
    const admin = sandbox.paymentStatusHtml(payment);
    expect(admin).toContain('<span class="text-muted">有料</span>: <span class="badge text-bg-secondary">支払済み</span>');
    expect(admin).toContain('<span class="payment-overdue">ゼロ</span>: <span class="badge text-bg-danger">未払い</span><span class="payment-overdue ms-2">滞納</span>');
    expect(admin).toContain('<div>最終支払日: 2026-12-01</div>');
    expect(admin).toContain('<div class="">団費: 2026年12月まで支払済み</div>');
    expect(admin).toContain('<div class="payment-unpaid-summary mt-2">未払いの演奏会費: ゼロ、空、未定義</div>');
    expect(admin).not.toMatch(/5,000円|金額未設定/);
    expect(sandbox.performanceFeeAmountLabel(appState.performances[1])).toBe('未設定');
});
