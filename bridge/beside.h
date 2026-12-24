// SPDX-License-Identifier: GPL-3.0-or-later
//
// The user's own Claude Desktop beside Kdenlive. Claude opens a chat in a window of its own, and that
// one window is put next to Kdenlive and kept there. Claude itself is not touched: its window is only
// moved, raised and minimized, as the user could do by hand, and all its other windows stay as they are.

#pragma once

#include "claude.h"
#include "talk.h"

#include <QDesktopServices>
#include <QElapsedTimer>
#include <QMainWindow>
#include <QMenu>
#include <QSaveFile>
#include <QSet>
#include <QTimer>
#include <QToolButton>
#include <QUrl>

#ifdef Q_OS_WIN
#include <dwmapi.h>
#include <windows.h>
#endif

// The windows of Claude Desktop, and where they are on the screen.
namespace Desk
{
struct Found {
    quintptr id;
    QString title;
};

#ifdef Q_OS_WIN
static HWND hwnd(quintptr id)
{
    return reinterpret_cast<HWND>(id);
}

static quint32 owner(quintptr id)
{
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd(id), &pid);
    return pid;
}

static bool isClaude(HWND h)
{
    wchar_t text[1024];
    if (!IsWindowVisible(h) || !GetClassNameW(h, text, 1024) || wcscmp(text, L"Chrome_WidgetWin_1") != 0) {
        return false;
    }
    // Its small helpers, such as the quick entry, menus and tips, are low or cannot be resized.
    RECT r{};
    const int least = MulDiv(250, int(qMax(96u, GetDpiForWindow(h))), 96);
    if (!(GetWindowLongPtrW(h, GWL_STYLE) & WS_THICKFRAME) || (GetWindowLongPtrW(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW)
        || (!IsIconic(h) && GetWindowRect(h, &r) && (r.right - r.left < least || r.bottom - r.top < least))) {
        return false;
    }
    DWORD elsewhere = 0; // on another desktop
    if (SUCCEEDED(DwmGetWindowAttribute(h, DWMWA_CLOAKED, &elsewhere, sizeof elsewhere)) && elsewhere) {
        return false;
    }
    bool is = false;
    if (HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, owner(quintptr(h)))) {
        DWORD n = 1024;
        is = QueryFullProcessImageNameW(p, 0, text, &n) && QFileInfo(QDir::fromNativeSeparators(QString::fromWCharArray(text, int(n)))).fileName().compare(QLatin1String("claude.exe"), Qt::CaseInsensitive) == 0;
        CloseHandle(p);
    }
    return is;
}

// The one used last comes first.
static QList<Found> windows()
{
    QList<Found> all;
    EnumWindows(
        [](HWND h, LPARAM list) -> BOOL {
            if (isClaude(h)) {
                wchar_t t[256];
                reinterpret_cast<QList<Found> *>(list)->append({quintptr(h), QString::fromWCharArray(t, GetWindowTextW(h, t, 256))});
            }
            return TRUE;
        },
        reinterpret_cast<LPARAM>(&all));
    return all;
}

// Windows draws an invisible border around a window. It must not leave a gap between two of them.
static QRect seen(quintptr id)
{
    RECT r{};
    if (FAILED(DwmGetWindowAttribute(hwnd(id), DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof r)) || r.right <= r.left) {
        GetWindowRect(hwnd(id), &r);
    }
    return {QPoint(r.left, r.top), QPoint(r.right - 1, r.bottom - 1)};
}

// Another program is never waited for: if Claude is busy, it moves its window when it gets to it.
static bool place(quintptr id, const QRect &to, bool ours)
{
    RECT all{};
    GetWindowRect(hwnd(id), &all);
    const QRect s = seen(id);
    const int x = to.left() + int(all.left) - s.left();
    const int y = to.top() + int(all.top) - s.top();
    const int w = to.width() + int(all.right - all.left) - s.width();
    const int h = to.height() + int(all.bottom - all.top) - s.height();
    return SetWindowPos(hwnd(id), nullptr, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE | (ours ? 0 : SWP_ASYNCWINDOWPOS));
}

static void under(quintptr id, quintptr other)
{
    SetWindowPos(hwnd(id), hwnd(other), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
}

static void minimize(quintptr id) { ShowWindowAsync(hwnd(id), SW_SHOWMINNOACTIVE); }
static void unfold(quintptr id) { ShowWindowAsync(hwnd(id), SW_SHOWNOACTIVATE); }

static void toFront(quintptr id)
{
    if (IsIconic(hwnd(id))) {
        ShowWindowAsync(hwnd(id), SW_RESTORE);
    }
    SetForegroundWindow(hwnd(id));
}

static bool there(quintptr id) { return IsWindow(hwnd(id)) && IsWindowVisible(hwnd(id)); }
static bool minimized(quintptr id) { return IsIconic(hwnd(id)); }
static bool maximized(quintptr id) { return IsZoomed(hwnd(id)); }
static quintptr front() { return quintptr(GetForegroundWindow()); }
static bool dragging() { return (GetAsyncKeyState(VK_LBUTTON) | GetAsyncKeyState(VK_RBUTTON)) & 0x8000; }

// The part of its screen that the taskbar leaves free.
static QRect room(quintptr id)
{
    MONITORINFO m{};
    m.cbSize = sizeof m;
    GetMonitorInfoW(MonitorFromWindow(hwnd(id), MONITOR_DEFAULTTONEAREST), &m);
    return {QPoint(m.rcWork.left, m.rcWork.top), QPoint(m.rcWork.right - 1, m.rcWork.bottom - 1)};
}

static double scale(quintptr id)
{
    const UINT dpi = GetDpiForWindow(hwnd(id));
    return dpi ? dpi / 96.0 : 1;
}

constexpr bool can = true;
#else
// So far only on Windows. Elsewhere there is the chat inside Kdenlive.
static quint32 owner(quintptr) { return 0; }
static QList<Found> windows() { return {}; }
static QRect seen(quintptr) { return {}; }
static bool place(quintptr, const QRect &, bool) { return false; }
static void under(quintptr, quintptr) {}
static void minimize(quintptr) {}
static void unfold(quintptr) {}
static void toFront(quintptr) {}
static bool there(quintptr) { return false; }
static bool minimized(quintptr) { return false; }
static bool maximized(quintptr) { return false; }
static quintptr front() { return 0; }
static bool dragging() { return false; }
static QRect room(quintptr) { return {}; }
static double scale(quintptr) { return 1; }
constexpr bool can = false;
#endif
}

class Beside : public QObject
{
public:
    enum State { Alone, Waiting, Together };

    std::function<void()> changed;

    explicit Beside(QMainWindow *w)
        : QObject(w)
        , m_w(w)
    {
        m_kept = readJson(file());
        QObject::connect(&m_tick, &QTimer::timeout, this, [this]() { tick(); });
        if (!Desk::can) {
            return;
        }
        // The two that stood side by side before Kdenlive was closed.
        const quintptr last = quintptr(m_kept.value(QStringLiteral("window")).toString().toULongLong());
        const auto open = Desk::windows();
        for (const Desk::Found &f : open) {
            if (f.id == last && Desk::owner(last) == quint32(m_kept.value(QStringLiteral("program")).toDouble())) {
                m_coming = last;
                QTimer::singleShot(400, this, [this, last]() { take(last, true); });
                return;
            }
        }
        if (last) { // Kdenlive was made narrower only for Claude
            m_w->restoreGeometry(before());
            keep(QStringLiteral("window"), QString());
        }
    }

    State state() const { return m_claude || m_coming ? Together : m_waiting ? Waiting : Alone; }
    bool declined() const { return m_declined; }
    quintptr claude() const { return m_claude; }

    // From now on the next window that Claude Desktop opens is the one.
    void wait()
    {
        if (!Desk::can || m_claude || m_coming) {
            return;
        }
        m_known.clear();
        const auto open = Desk::windows();
        for (const Desk::Found &f : open) {
            m_known.insert(f.id);
        }
        m_fresh = 0;
        m_declined = false;
        m_waiting = true;
        m_since.start();
        m_tick.start(400);
        tell();
    }

    void dontWait()
    {
        m_waiting = false;
        m_declined = true;
        m_tick.stop();
        tell();
    }

    // again: the two stood side by side before, so the place Kdenlive has now is not its own.
    void take(quintptr claude, bool again = false)
    {
        m_coming = 0;
        if (!Desk::there(claude)) {
            return;
        }
        if (m_claude) {
            letGo();
        }
        m_waiting = false;
        m_claude = claude;
        m_wasAt = Desk::seen(claude);
        m_before = again ? before() : QByteArray();
        if (m_before.isEmpty()) {
            m_before = m_w->saveGeometry();
        }
        m_down = m_gap = m_big = m_together = false;
        m_least = int(260 * Desk::scale(own()));
        keep(QStringLiteral("window"), QString::number(claude));
        keep(QStringLiteral("program"), double(Desk::owner(claude)));
        keep(QStringLiteral("before"), QString::fromLatin1(m_before.toBase64()));
        if (m_w->isMinimized() || m_w->isMaximized() || m_w->isFullScreen()) {
            m_w->showNormal();
        }
        if (Desk::minimized(claude) || Desk::maximized(claude)) {
            Desk::unfold(claude);
        }
        tile();
        m_tick.start(120);
        tell();
    }

    // Both get back the place they had.
    void letGo(bool there = true)
    {
        const quintptr claude = m_claude;
        m_claude = 0;
        m_settling = 0;
        m_tick.stop();
        if (claude && there) {
            Desk::place(claude, m_wasAt, false);
        }
        if (!m_w->isMinimized()) {
            m_w->restoreGeometry(m_before);
        }
        keep(QStringLiteral("window"), QString());
        tell();
    }

    // The add-on's own chat was open when Kdenlive was closed.
    bool inside() const { return m_kept.value(QStringLiteral("inside")).toBool(!Desk::can); }
    void inside(bool on) { keep(QStringLiteral("inside"), on); }

    QString title() const
    {
        const auto open = Desk::windows();
        for (const Desk::Found &f : open) {
            if (f.id == (m_claude ? m_claude : m_coming)) {
                return f.title;
            }
        }
        return {};
    }

private:
    QMainWindow *m_w;
    QTimer m_tick;
    QJsonObject m_kept;
    QSet<quintptr> m_known;
    quintptr m_fresh{0};
    bool m_waiting{false};
    bool m_declined{false};
    QElapsedTimer m_since;

    quintptr m_claude{0};
    quintptr m_coming{0}; // the one from last time, until Kdenlive's window is ready for it
    QByteArray m_before; // where Kdenlive was
    QRect m_wasAt;       // where Claude's window was
    QRect m_kdenliveAt;
    QRect m_claudeAt;
    QRect m_to; // where Claude's window is on its way to
    int m_settling{0};
    int m_least{0};     // Claude's window cannot be narrower than this
    bool m_down{false}; // both are minimized
    bool m_wentDown{false};
    bool m_gap{false}; // only Claude is minimized
    bool m_big{false}; // Kdenlive is maximized above it
    bool m_together{false}; // one of the two is what the user works in
    QElapsedTimer m_moved; // since the windows were last told to unfold or minimize

    static QString file() { return homeFolder() + QStringLiteral("/beside.json"); }
    quintptr own() const { return quintptr(m_w->winId()); }
    QByteArray before() const { return QByteArray::fromBase64(m_kept.value(QStringLiteral("before")).toString().toLatin1()); }

    void tell()
    {
        if (changed) {
            changed();
        }
    }

    void keep(const QString &name, const QJsonValue &value)
    {
        if (m_kept.value(name) == value) {
            return;
        }
        m_kept.insert(name, value);
        QDir().mkpath(homeFolder());
        QSaveFile f(file());
        if (f.open(QIODevice::WriteOnly)) {
            f.write(QJsonDocument(m_kept).toJson(QJsonDocument::Compact));
            f.commit();
        }
    }

    void tick()
    {
        if (m_claude) {
            together();
        } else if (m_waiting) {
            look();
        }
    }

    void look()
    {
        const auto open = Desk::windows();
        for (const Desk::Found &f : open) {
            if (!m_known.contains(f.id)) {
                if (open.size() == 1) { // Claude has only just been opened: this is its main window
                    m_known.insert(f.id);
                    return;
                }
                // A new window is shown first and gets its place then.
                if (f.id == m_fresh) {
                    take(f.id);
                } else {
                    m_fresh = f.id;
                }
                return;
            }
        }
        if (m_since.elapsed() > 20 * 60000) {
            m_waiting = false;
            m_tick.stop();
            tell();
        }
    }

    int wide(const QRect &room) const
    {
        const double wanted = m_kept.value(QStringLiteral("wide")).toDouble(420) * Desk::scale(own());
        return qMax(m_least, qMin(int(wanted), room.width() / 2));
    }

    // Kdenlive on the left, Claude on the right, and nothing between or under them.
    void tile()
    {
        const QRect room = Desk::room(own());
        QRect left = room;
        left.setRight(room.right() - wide(room));
        Desk::place(own(), left, true);
        m_kdenliveAt = Desk::seen(own());
        follow(room);
    }

    // Claude's window fills what Kdenlive leaves free beside it.
    void follow(const QRect &room)
    {
        QRect right(QPoint(m_kdenliveAt.right() + 1, m_kdenliveAt.top()), QPoint(room.right(), m_kdenliveAt.bottom()));
        if (right.width() < m_least) { // too little room: Kdenlive gives way, as far as it can
            right.setLeft(room.right() - m_least + 1);
            QRect rest = m_kdenliveAt;
            rest.setRight(right.left() - 1);
            if (rest.width() < right.width()) {
                rest.setLeft(room.left());
            }
            Desk::place(own(), rest, true);
            m_kdenliveAt = Desk::seen(own());
        }
        m_to = right;
        m_settling = 1;
        if (!Desk::place(m_claude, m_to, false)) {
            letGo(false); // Claude runs with more rights than Kdenlive
        }
    }

    void remember(const QRect &claude) { keep(QStringLiteral("wide"), qRound(claude.width() / Desk::scale(own()))); }

    static bool same(const QRect &a, const QRect &b)
    {
        return qAbs(a.left() - b.left()) < 3 && qAbs(a.top() - b.top()) < 3 && qAbs(a.right() - b.right()) < 3 && qAbs(a.bottom() - b.bottom()) < 3;
    }

    bool justMoved() const { return m_moved.isValid() && m_moved.elapsed() < 1500; }

    void settle()
    {
        const QRect at = Desk::seen(m_claude);
        if (same(at, m_to)) {
            m_settling = 0;
            m_claudeAt = at;
            return;
        }
        if (qAbs(at.left() - m_to.left()) < 3 && at.width() > m_to.width() + 2 && m_least < at.width()) {
            m_least = at.width(); // it came, but cannot be as narrow as that
            tile();
            return;
        }
        ++m_settling;
        if (m_settling == 6 || m_settling == 14) {
            Desk::place(m_claude, m_to, false);
        } else if (m_settling > 22) {
            m_settling = 0;
            m_claudeAt = at;
        }
    }

    void together()
    {
        if (!Desk::there(m_claude)) { // the user closed it, or Claude itself
            letGo(false);
            wait();
            return;
        }
        const quintptr front = Desk::front();
        if (Desk::minimized(own())) {
            if (!m_down && !justMoved()) {
                m_down = true;
                m_wentDown = false;
                Desk::minimize(m_claude);
            } else if (Desk::minimized(m_claude)) {
                m_wentDown = true;
            } else if (m_wentDown && front == m_claude) { // back again through Claude's window
                Desk::unfold(own());
                m_down = false;
                m_moved.start();
            }
            return;
        }
        if (m_down) {
            m_down = false;
            Desk::unfold(m_claude);
            m_moved.start();
        }
        if (Desk::minimized(m_claude)) {
            if (!m_gap && !justMoved()) {
                m_gap = true;
                if (!m_big) {
                    Desk::place(own(), Desk::room(own()), true);
                }
            }
            return;
        }
        if (m_gap) {
            m_gap = false;
            if (!Desk::maximized(own())) {
                tile();
            }
        }

        const bool here = front && Desk::owner(front) == quint32(QCoreApplication::applicationPid());
        if ((here || front == m_claude) && !m_together) {
            here ? Desk::under(m_claude, own()) : Desk::under(own(), m_claude);
        }
        m_together = here || front == m_claude;

        if (m_settling) {
            settle();
            return;
        }
        if (Desk::dragging()) {
            return; // when it is let go of
        }
        m_big = Desk::maximized(own()) || m_w->isFullScreen();
        if (m_big || Desk::maximized(m_claude)) {
            return;
        }
        const QRect k = Desk::seen(own());
        const QRect c = Desk::seen(m_claude);
        // While a window folds or unfolds it can still have the size of its button in the taskbar.
        if (Desk::minimized(own()) || Desk::minimized(m_claude) || qMin(k.width(), c.width()) < 250 * Desk::scale(own())) {
            return;
        }
        if (!same(k, m_kdenliveAt)) {
            m_kdenliveAt = k;
            follow(Desk::room(own()));
            remember(m_to);
        } else if (!same(c, m_claudeAt)) {
            const int left = c.left() - m_claudeAt.left();
            const int right = c.right() - m_claudeAt.right();
            if (qAbs(left) > 80 * Desk::scale(own()) && qAbs(left - right) < 60) {
                letGo(false); // dragged away
                return;
            }
            m_claudeAt = m_to = c;
            remember(c);
            if (qAbs(left) >= 3) {
                QRect rest = m_kdenliveAt;
                rest.setRight(c.left() - 1);
                Desk::place(own(), rest, true);
                m_kdenliveAt = Desk::seen(own());
                if (m_kdenliveAt.right() > c.left()) { // Kdenlive needs more than that
                    follow(Desk::room(own()));
                }
            }
        }
    }
};

// Says in Kdenlive how the chat gets there. It goes by itself when Claude's window has come.
class Hint : public Card
{
public:
    std::function<void(quintptr)> chosen;
    std::function<void()> refused;

    explicit Hint(QWidget *over)
        : Card(over, Look::now().accent)
    {
        setObjectName(QStringLiteral("claude_beside"));
        setPalette(Look::palette(qApp->palette()));
        setFixedWidth(330);
        QFont bold = font();
        bold.setWeight(QFont::DemiBold);
        words(QStringLiteral("Your Claude chat beside Kdenlive"))->setFont(bold);
        words(QStringLiteral("In Claude, hold Ctrl and click the chat in the list on the left. It opens in a window of its own, and Kdenlive puts that window here, at its side. Your other Claude window stays where it is."));
        const auto open = Desk::windows();
        if (open.size() > 1) {
            words(QStringLiteral("Has it a window of its own already? Choose it:"), true);
            int n = 0;
            for (const Desk::Found &f : open) {
                if (++n > 5) {
                    break;
                }
                auto *one = new Pill(f.title.isEmpty() ? QStringLiteral("Claude") : f.title, Pill::Outline, this);
                QObject::connect(one, &QAbstractButton::clicked, this, [this, f]() { chosen(f.id); });
                column->addWidget(one);
            }
        }
        auto *h = row();
        auto *go = new Pill(open.isEmpty() ? QStringLiteral("Open Claude") : QStringLiteral("Go to Claude"), Pill::Solid, this);
        QObject::connect(go, &QAbstractButton::clicked, this, []() {
            const auto now = Desk::windows();
            if (now.isEmpty()) {
                QDesktopServices::openUrl(QUrl(QStringLiteral("claude://code/new")));
            } else {
                Desk::toFront(now.first().id);
            }
        });
        h->addWidget(go);
        auto *no = new Pill(QStringLiteral("Not now"), Pill::Quiet, this);
        QObject::connect(no, &QAbstractButton::clicked, this, [this]() { refused(); });
        h->addWidget(no);
        h->addStretch();
    }

    // Under the button that brings it up, inside the window.
    void open(QWidget *under)
    {
        adjustSize();
        resize(width(), column->hasHeightForWidth() ? column->totalHeightForWidth(width()) : height());
        QWidget *w = parentWidget();
        const QPoint p = under && under->isVisible() ? under->mapTo(w, QPoint(0, under->height() + 6)) : QPoint(w->width(), 60);
        move(qBound(8, p.x(), qMax(8, w->width() - width() - 12)), p.y());
        show();
        raise();
    }
};
