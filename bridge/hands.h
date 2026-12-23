// SPDX-License-Identifier: GPL-3.0-or-later
//
// All the rest of Kdenlive's window, used the way a person uses it: found by the words that can be
// read there, then clicked, set, typed into or dragged. The pointer of whoever asked shows where.
// The user's own mouse stays free.

#pragma once

#include "crew.h"

#include <QAbstractButton>
#include <QAbstractItemView>
#include <QAbstractSlider>
#include <QAction>
#include <QBuffer>
#include <QComboBox>
#include <QContextMenuEvent>
#include <QDialog>
#include <QDockWidget>
#include <QDoubleSpinBox>
#include <QDropEvent>
#include <QFormLayout>
#include <QGroupBox>
#include <QHeaderView>
#include <QLabel>
#include <QLineEdit>
#include <QMenu>
#include <QMenuBar>
#include <QMimeData>
#include <QMouseEvent>
#include <QPersistentModelIndex>
#include <QPlainTextEdit>
#include <QScrollArea>
#include <QScrollBar>
#include <QSpinBox>
#include <QTabBar>
#include <QTextDocumentFragment>
#include <QTextEdit>
#include <QToolButton>
#include <QTreeView>
#include <QWheelEvent>

#include <memory>

class Hands : public QObject
{
public:
    explicit Hands(Crew *crew)
        : QObject(crew)
        , m_crew(crew)
    {
        crew->hands = [this](QLocalSocket *from, const QString &who, const QJsonObject &ask) {
            m_jobs << Job{from, who, ask};
            // Not from here: a step may open a dialog and wait in it, and until this returns
            // nothing more is read from the connection.
            QTimer::singleShot(0, this, [this]() { begin(); });
        };
    }

protected:
    // The user may be typing meanwhile, in the chat or anywhere else. Their keys go on going there.
    bool eventFilter(QObject *o, QEvent *e) override
    {
        switch (e->type()) {
        case QEvent::ShortcutOverride:
        case QEvent::KeyPress:
        case QEvent::KeyRelease:
        case QEvent::InputMethod:
            if (e->spontaneous() && o->isWidgetType() && m_typing && o == QApplication::focusWidget() && o != m_typing && !QApplication::activeModalWidget() && !popup()) {
                const std::unique_ptr<QEvent> same(e->clone());
                same->setAccepted(e->isAccepted());
                QApplication::sendEvent(m_typing, same.get());
                e->setAccepted(same->isAccepted());
                return true;
            }
            break;
        default:
            break;
        }
        return false;
    }

private:
    // Something a person can use or read.
    struct Control
    {
        QPointer<QWidget> widget;
        QPersistentModelIndex row; // of a list
        int tab{-1};               // of a tab bar
        QPointer<QAction> entry;   // of an open menu
        QString kind;
        QString name;
        QString value;
        QString about;
        QPoint spot{-1, -1}; // the place itself, where it was asked for by place
        int clip{-1};        // on the timeline
        bool usable{true};
    };
    struct Job
    {
        QPointer<QLocalSocket> from;
        QString who;
        QJsonObject ask;
    };

    Crew *m_crew;
    QList<Job> m_jobs;
    bool m_busy{false};
    QJsonArray m_did;
    QPointer<QWidget> m_section;
    bool m_opened{false}; // it was closed before
    QPointer<QWidget> m_typing; // where the keyboard was, and goes back to
    QWidget *m_before{nullptr}; // the dialog or menu that was open when this began; only to compare
    QList<QWidget *> m_were;    // and the other windows
    int m_waited{0};

    QHash<int, Control> m_known; // what has been listed, by its number
    int m_last{0};
    struct Seen
    {
        QPointer<QWidget> widget;
        double scale{1};
    };
    QHash<QString, Seen> m_seen; // the last picture everybody got

    static constexpr int FLIGHT = 260;
    static constexpr int SETTLE = 130;

    // What was planned for a request ends with it.
    void later(int ms, const std::function<void()> &f)
    {
        QTimer::singleShot(ms, this, [this, f, turn = m_turn]() {
            if (turn == m_turn) {
                f();
            }
        });
    }
    int m_turn{0};

    // ---------------------------------------------------------------- words

    static QString clean(QString t, int most = 90)
    {
        if (Qt::mightBeRichText(t)) {
            t = QTextDocumentFragment::fromHtml(t).toPlainText();
        }
        t = t.section(QLatin1Char('\n'), 0, 0);
        QString out;
        for (int i = 0; i < t.size(); ++i) {
            if (t.at(i) == QLatin1Char('&') && i + 1 < t.size()) {
                ++i;
            }
            out += t.at(i);
        }
        out = out.simplified();
        return out.size() > most ? out.left(most - 1) + QChar(0x2026) : out;
    }

    // What a label says, also where there is no room to show all of it.
    static QString said(const QLabel *l)
    {
        return l->text().contains(QChar(0x2026)) && !l->toolTip().isEmpty() ? l->toolTip() : l->text();
    }

    static QString bare(QString t)
    {
        t.remove(QChar(0x2026)).remove(s("..."));
        t = t.simplified();
        while (t.endsWith(QLatin1Char(':'))) {
            t.chop(1);
        }
        return t;
    }
    static bool same(const QString &a, const QString &b) { return bare(a).compare(bare(b), Qt::CaseInsensitive) == 0; }

    // The chat, the pointers and the switch belong to the user, not to Claude.
    static bool ours(const QWidget *w)
    {
        for (; w; w = w->parentWidget()) {
            if (w->objectName().startsWith(QLatin1String("claude_"))) {
                return true;
            }
        }
        return false;
    }

    // Some parts are folded away by giving them no height at all.
    static bool folded(const QWidget *w)
    {
        for (; w && !w->isWindow(); w = w->parentWidget()) {
            if (w->width() < 2 || w->height() < 2) {
                return true;
            }
        }
        return false;
    }

    // The words next to a field: in its form, to its left, or right above it.
    static QString besides(QWidget *w)
    {
        QWidget *p = w->parentWidget();
        for (int up = 0; p && up < 3; ++up, p = p->parentWidget()) {
            if (auto *form = qobject_cast<QFormLayout *>(p->layout()); form && up == 0) {
                if (auto *l = qobject_cast<QLabel *>(form->labelForField(w))) {
                    return clean(said(l));
                }
            }
            const QRect me(w->mapTo(p, QPoint(0, 0)), w->size());
            const auto labels = p->findChildren<QLabel *>();
            QLabel *best = nullptr;
            int least = 420;
            for (QLabel *l : labels) {
                if (l->buddy() == w) {
                    return clean(said(l));
                }
                if (!l->isVisible() || l->text().trimmed().isEmpty() || l->text().size() > 160 || folded(l)) {
                    continue;
                }
                const QRect r(l->mapTo(p, QPoint(0, 0)), l->size());
                const int high = qMin(me.bottom(), r.bottom()) - qMax(me.top(), r.top());
                const int wide = qMin(me.right(), r.right()) - qMax(me.left(), r.left());
                int far = 0;
                if (high > qMin(me.height(), r.height()) / 2 && r.left() < me.left()) {
                    far = qMax(0, me.left() - r.right());
                } else if (wide > 8 && r.bottom() <= me.top() + 4) {
                    far = 60 + (me.top() - r.bottom()) * 5;
                } else if (high > qMin(me.height(), r.height()) / 2 && r.left() >= me.right() - 2 && r.left() - me.right() < 14) {
                    far = 150; // a unit, such as dB
                } else {
                    continue;
                }
                if (far < least) {
                    least = far;
                    best = l;
                }
            }
            if (best) {
                return clean(said(best));
            }
            if (p->isWindow()) {
                break;
            }
        }
        return {};
    }

    // "buttonAdd" and "TimecodeDisplay" as words.
    static QString words(QString t)
    {
        t = t.section(s("::"), -1).section(QLatin1Char('#'), 0, 0);
        static const QRegularExpression parts(s("(?<=[a-z0-9])(?=[A-Z])|_+"));
        return t.replace(parts, s(" ")).simplified().toLower();
    }

    static bool someWords(const QString &t)
    {
        return std::any_of(t.cbegin(), t.cend(), [](QChar c) { return c.isLetterOrNumber(); });
    }

    // The first class that is Kdenlive's own and not one of Qt or KDE.
    static QString ownClass(const QWidget *w)
    {
        const QString c = QString::fromLatin1(w->metaObject()->className());
        return c.startsWith(QLatin1Char('Q')) || c.contains(s("::")) ? QString() : c;
    }

    static QString nameOf(QWidget *w)
    {
        QString t;
        if (QWidget *wheel = w->parentWidget(); wheel && isA(wheel, "ColorWheel") && qobject_cast<QAbstractSpinBox *>(w)) {
            const auto three = wheel->findChildren<QAbstractSpinBox *>(Qt::FindDirectChildrenOnly);
            const QStringList colours{s("red"), s("green"), s("blue")};
            return colours.value(int(three.indexOf(static_cast<QAbstractSpinBox *>(w))));
        }
        if (auto *b = qobject_cast<QAbstractButton *>(w)) {
            t = clean(b->text());
            auto *tool = qobject_cast<QToolButton *>(w);
            if (!someWords(t) && tool && tool->defaultAction()) {
                t = clean(tool->defaultAction()->text());
            }
            if (!someWords(t)) { // "..." is what the designer of a form leaves when there is only an icon
                t.clear();
            }
        } else {
            t = clean(w->accessibleName());
            if (t.isEmpty()) {
                t = besides(w);
            }
        }
        if (t.size() < 3 && !clean(w->toolTip()).isEmpty()) { // "L" and "R" beside a slider say little
            t = clean(w->toolTip());
        }
        if (t.isEmpty()) {
            t = clean(w->accessibleName());
        }
        if (t.isEmpty()) {
            t = clean(w->property("placeholderText").toString());
        }
        if (t.isEmpty() && !w->objectName().startsWith(QLatin1String("qt_"))) {
            t = words(w->objectName());
        }
        return t.isEmpty() ? words(ownClass(w)) : t;
    }

    // The section a widget is in, for what has no name of its own.
    static QString sectionOf(const QWidget *w)
    {
        for (; w; w = w->parentWidget()) {
            if (isDock(w) || w->isWindow()) {
                return clean(w->windowTitle());
            }
        }
        return {};
    }

    // ---------------------------------------------------------------- what there is

    static QString onOff(bool on) { return on ? s("on") : s("off"); }

    void walk(QWidget *w, QList<Control> &all) const
    {
        if (!w || !w->isVisible() || w->width() < 2 || w->height() < 2 || ours(w) || all.size() > 600) {
            return;
        }
        Control c;
        c.widget = w;
        c.usable = w->isEnabled();
        if (auto *m = qobject_cast<QMenu *>(w)) {
            const auto entries = m->actions();
            for (QAction *a : entries) {
                if (a->isVisible() && !a->isSeparator() && !clean(a->text()).isEmpty()) {
                    Control e = c;
                    e.entry = a;
                    e.kind = s("menu entry");
                    e.name = clean(a->text());
                    e.value = a->isCheckable() ? onOff(a->isChecked()) : a->menu() ? s("opens a menu") : QString();
                    e.usable = a->isEnabled();
                    all << e;
                }
            }
            return;
        }
        if (auto *b = qobject_cast<QAbstractButton *>(w)) {
            if (w->width() < 4 || w->height() < 4 || isA(w, "KDDockWidgets::QtWidgets::Button") || isA(w, "QDockWidgetTitleButton")) {
                return;
            }
            auto *tool = qobject_cast<QToolButton *>(w);
            c.kind = isA(w, "QCheckBox") ? s("tick box") : isA(w, "QRadioButton") ? s("choice button") : s("button");
            c.name = nameOf(w);
            c.value = b->isCheckable() ? onOff(b->isChecked()) : tool && (tool->menu() || tool->popupMode() == QToolButton::InstantPopup) ? s("opens a menu") : QString();
            if (!c.name.isEmpty()) {
                all << c;
            }
            return;
        }
        if (auto *b = qobject_cast<QComboBox *>(w)) {
            c.kind = s("list");
            c.name = nameOf(w);
            c.value = clean(b->currentText());
            QStringList some;
            for (int i = 0; i < b->count() && i < 14; ++i) {
                if (!b->itemText(i).isEmpty()) {
                    some << clean(b->itemText(i), 40);
                }
            }
            c.about = some.join(s(" | ")) + (b->count() > 14 ? s(" | \u2026%1 in all").arg(b->count()) : QString());
            all << c;
            return;
        }
        if (auto *b = qobject_cast<QAbstractSpinBox *>(w)) {
            c.kind = s("number");
            c.name = nameOf(w);
            c.value = b->text();
            if (auto *i = qobject_cast<QSpinBox *>(w)) {
                c.about = range(i->minimum(), i->maximum());
            } else if (auto *d = qobject_cast<QDoubleSpinBox *>(w)) {
                c.about = range(d->minimum(), d->maximum());
            }
            all << c;
            return;
        }
        if (auto *b = qobject_cast<QAbstractSlider *>(w)) {
            // Kdenlive's own field for values has a slider under its name; the number beside it does the same.
            if (!qobject_cast<QScrollBar *>(w) && !isA(w, "CustomLabel")) {
                c.kind = s("slider");
                c.name = nameOf(w);
                c.value = QString::number(b->value());
                c.about = range(b->minimum(), b->maximum());
                all << c;
            }
            return;
        }
        if (auto *e = qobject_cast<QLineEdit *>(w)) {
            c.kind = s("field");
            c.name = nameOf(w);
            if (!e->placeholderText().isEmpty() && besides(w).isEmpty() && w->toolTip().isEmpty()) {
                c.name = clean(e->placeholderText());
            }
            c.value = clean(e->text(), 200);
            c.usable = c.usable && !e->isReadOnly();
            all << c;
            return;
        }
        if (isA(w, "QTextEdit") || isA(w, "QPlainTextEdit")) {
            const bool only = w->property("readOnly").toBool();
            c.kind = only ? s("words") : s("text");
            c.name = only ? elideText(textOf(w), 400) : nameOf(w);
            c.value = only ? QString() : elideText(textOf(w), 400);
            if (!c.name.isEmpty() || !only) {
                all << c;
            }
            return;
        }
        if (auto *t = qobject_cast<QTabBar *>(w)) {
            for (int i = 0; i < t->count(); ++i) {
                if (t->isTabVisible(i)) {
                    Control e = c;
                    e.tab = i;
                    e.kind = s("tab");
                    e.name = clean(t->tabText(i).isEmpty() ? t->tabToolTip(i) : t->tabText(i));
                    e.value = i == t->currentIndex() ? s("open") : QString();
                    e.usable = c.usable && t->isTabEnabled(i);
                    all << e;
                }
            }
            return;
        }
        if (auto *v = qobject_cast<QAbstractItemView *>(w)) {
            if (qobject_cast<QHeaderView *>(w)) {
                return;
            }
            rows(v, all);
            return;
        }
        if (isA(w, "QQuickWidget") || isA(w, "QGraphicsView")) {
            c.kind = s("picture");
            c.name = nameOf(w).isEmpty() || isA(w, "QQuickWidget") ? sectionOf(w) : nameOf(w);
            c.value = byPlace(w);
            all << c;
            return;
        }
        if (auto *l = qobject_cast<QLabel *>(w)) {
            c.kind = s("words");
            const QString t = said(l);
            c.name = elideText(Qt::mightBeRichText(t) ? QTextDocumentFragment::fromHtml(t).toPlainText() : t, 300);
            if (c.name.size() > 2 && !l->buddy()) {
                all << c;
            }
            return;
        }
        if (auto *g = qobject_cast<QGroupBox *>(w); g && g->isCheckable()) {
            c.kind = s("tick box");
            c.name = clean(g->title());
            c.value = onOff(g->isChecked());
            all << c;
        }
        // Its parts, in the order they are read.
        QList<QWidget *> parts;
        const auto kids = w->children();
        for (QObject *k : kids) {
            auto *x = qobject_cast<QWidget *>(k);
            if (x && x->isVisible() && !x->isWindow()) {
                parts << x;
            }
        }
        std::stable_sort(parts.begin(), parts.end(), [](const QWidget *a, const QWidget *b) {
            const bool row = qMin(a->geometry().bottom(), b->geometry().bottom()) - qMax(a->y(), b->y()) > qMin(a->height(), b->height()) / 2;
            return row ? a->x() < b->x() : a->y() < b->y();
        });
        if (parts.isEmpty()) {
            // Kdenlive draws many of its own: wheels, curves, keyframe strips, scopes.
            if (w->width() > 16 && w->height() > 10 && !ownClass(w).isEmpty() && !isA(w, "QFrame")) {
                c.kind = s("picture");
                c.name = nameOf(w);
                c.value = byPlace(w);
                all << c;
            }
            return;
        }
        for (QWidget *k : std::as_const(parts)) {
            walk(k, all);
        }
    }

    static QString byPlace(const QWidget *w) { return s("%1x%2, use it by place").arg(w->width()).arg(w->height()); }
    static QString range(double a, double b) { return a <= -1e6 || b >= 1e6 ? QString() : s("%1 to %2").arg(a).arg(b); }
    static QString elideText(QString t, int n) { return (t = t.trimmed()).size() > n ? t.left(n - 1) + QChar(0x2026) : t; }

    static QString textOf(QWidget *w)
    {
        if (auto *p = qobject_cast<QPlainTextEdit *>(w)) {
            return p->toPlainText();
        }
        auto *t = qobject_cast<QTextEdit *>(w);
        return t ? t->toPlainText() : QString();
    }

    static QString rowText(const QModelIndex &i)
    {
        QStringList cells;
        const int n = i.model()->columnCount(i.parent());
        for (int c = 0; c < n && c < 6; ++c) {
            const QString t = clean(i.siblingAtColumn(c).data(Qt::DisplayRole).toString(), 120);
            if (!t.isEmpty() && !cells.contains(t)) {
                cells << t;
            }
        }
        if (cells.isEmpty()) {
            cells << clean(i.data(Qt::ToolTipRole).toString(), 120);
        }
        return cells.join(s(" \u00b7 "));
    }

    Control rowOf(QAbstractItemView *v, const QModelIndex &i) const
    {
        Control c;
        c.widget = v;
        c.row = i;
        c.kind = s("row");
        c.name = rowText(i);
        QStringList is;
        if (v->selectionModel() && v->selectionModel()->isSelected(i)) {
            is << s("selected");
        }
        if (i.data(Qt::CheckStateRole).isValid()) {
            is << onOff(i.data(Qt::CheckStateRole).toInt() == Qt::Checked);
        }
        auto *tree = qobject_cast<QTreeView *>(v);
        if (tree && i.model()->hasChildren(i)) {
            is << (tree->isExpanded(i) ? s("unfolded") : s("folded"));
        }
        c.value = is.join(s(", "));
        c.usable = v->isEnabled() && (i.flags() & Qt::ItemIsEnabled);
        return c;
    }

    // The rows that can be seen now. Some of Kdenlive's lists have whole panels as rows.
    void rows(QAbstractItemView *v, QList<Control> &all) const
    {
        if (!v->model()) {
            return;
        }
        const QRect seen = v->viewport()->rect();
        int shown = 0;
        const auto take = [&](const QModelIndex &i) {
            if (QWidget *own = v->indexWidget(i)) {
                walk(own, all);
            } else if (!rowText(i).isEmpty()) {
                all << rowOf(v, i);
            }
            return ++shown < 60;
        };
        if (auto *tree = qobject_cast<QTreeView *>(v)) {
            for (QModelIndex i = tree->indexAt(QPoint(4, 2)); i.isValid() && tree->visualRect(i).top() <= seen.bottom(); i = tree->indexBelow(i)) {
                if (!take(i.siblingAtColumn(0))) {
                    break;
                }
            }
        } else {
            const int n = v->model()->rowCount(v->rootIndex());
            for (int r = 0; r < n && r < 4000; ++r) {
                const QModelIndex i = v->model()->index(r, 0, v->rootIndex());
                if (v->visualRect(i).intersects(seen) && !take(i)) {
                    break;
                }
            }
        }
        if (shown == 0 && !v->model()->hasChildren(v->rootIndex())) {
            Control c;
            c.widget = v;
            c.kind = s("words");
            c.name = s("(an empty list)");
            all << c;
        }
    }

    // Which part of which kind of thing this is: the third button of a mixer strip, for example.
    static QString place(const QWidget *w)
    {
        const QWidget *home = w->parentWidget();
        while (home && ownClass(home).isEmpty()) {
            home = home->isWindow() ? nullptr : home->parentWidget();
        }
        if (!home) {
            return {};
        }
        QString inner = w->objectName();
        if (inner.isEmpty() || inner.startsWith(QLatin1String("qt_"))) {
            int n = 0;
            const auto all = home->findChildren<QWidget *>();
            for (const QWidget *x : all) {
                if (x == w) {
                    break;
                }
                n += x->metaObject() == w->metaObject();
            }
            inner = QString::number(n);
        }
        return s("%1/%2/%3").arg(ownClass(home), QString::fromLatin1(w->metaObject()->className()), inner);
    }

    // Where several are alike, the heading of the part each is in tells them apart: "A2: Mute".
    static void distinguish(QList<Control> &all)
    {
        QList<int> done;
        for (int round = 0; round < 2; ++round) { // the same words, then the same place with other words
            QHash<QString, QList<int>> alike;
            for (int i = 0; i < all.size(); ++i) {
                const Control &c = all[i];
                if (!c.widget || c.kind == s("words") || c.kind == s("row") || c.entry || c.tab >= 0) {
                    continue;
                }
                const QString key = round == 0 ? c.name.toLower() : place(c.widget);
                if (!key.isEmpty()) {
                    alike[c.kind + QLatin1Char('/') + key] << i;
                }
            }
            for (const QList<int> &group : std::as_const(alike)) {
                if (group.size() < 2) {
                    continue;
                }
                QHash<int, QString> heads;
                for (int i : group) {
                    if (done.contains(i)) {
                        continue;
                    }
                    QWidget *at = all[i].widget;
                    while (at->parentWidget() && !at->isWindow()) {
                        QWidget *up = at->parentWidget();
                        const bool other = std::any_of(group.cbegin(), group.cend(), [&](int k) { return k != i && all[k].widget != all[i].widget && up->isAncestorOf(all[k].widget); });
                        if (other) {
                            break;
                        }
                        at = up;
                    }
                    heads.insert(i, heading(at, all[i]));
                }
                for (auto h = heads.cbegin(); h != heads.cend(); ++h) {
                    if (!h.value().isEmpty() && !same(h.value(), all[h.key()].name)) {
                        all[h.key()].name.prepend(h.value() + s(": "));
                        done << h.key();
                    }
                }
            }
        }
        // Labels that only say what the control beside them is called need no line of their own.
        QSet<QString> names;
        for (const Control &c : std::as_const(all)) {
            if (c.kind != s("words")) {
                const auto parts = c.name.split(s(": "));
                for (const QString &p : parts) {
                    names << bare(p).toLower();
                }
            }
        }
        all.removeIf([&names](const Control &c) { return c.kind == s("words") && names.contains(bare(c.name).toLower()); });
    }

    static QString heading(QWidget *part, const Control &of)
    {
        if (auto *g = qobject_cast<QGroupBox *>(part); g && !g->title().isEmpty()) {
            return clean(g->title(), 40);
        }
        const auto labels = part->findChildren<QLabel *>();
        QLabel *top = nullptr;
        for (QLabel *l : labels) {
            if (l->isVisible() && !l->text().trimmed().isEmpty() && l->text().size() < 60 && !same(clean(l->text()), of.name)
                && (!top || l->mapTo(part, QPoint(0, 0)).y() < top->mapTo(part, QPoint(0, 0)).y())) {
                top = l;
            }
        }
        return top ? clean(said(top), 40) : QString();
    }

    int number(const Control &c)
    {
        for (auto k = m_known.cbegin(); k != m_known.cend(); ++k) {
            if (k->widget == c.widget && k->row == c.row && k->tab == c.tab && k->entry == c.entry && k->kind == c.kind) {
                m_known[k.key()] = c;
                return k.key();
            }
        }
        if (m_known.size() > 3000) {
            m_known.clear();
        }
        m_known.insert(++m_last, c);
        return m_last;
    }

    QJsonObject tell(const Control &c)
    {
        QJsonObject o{{s("kind"), c.kind}, {s("name"), c.name}};
        if (c.kind != s("words")) {
            o.insert(s("n"), number(c));
        }
        if (!c.value.isEmpty()) {
            o.insert(s("value"), c.value);
        }
        if (!c.about.isEmpty()) {
            o.insert(s("about"), c.about);
        }
        if (!c.usable) {
            o.insert(s("off"), true);
        }
        return o;
    }

    QJsonArray tell(const QList<Control> &all, int most = 160)
    {
        QJsonArray a;
        for (const Control &c : all) {
            if (a.size() == most) {
                a << QJsonObject{{s("kind"), s("words")}, {s("name"), s("\u2026%1 more; use find").arg(all.size() - most)}};
                break;
            }
            a << tell(c);
        }
        return a;
    }

    // ---------------------------------------------------------------- the parts of the window

    static bool isDock(const QObject *o) { return isA(o, "KDDockWidgets::QtWidgets::DockWidget") || isA(o, "KDDockWidgets::DockWidget") || isA(o, "KDDockWidgets::DockWidgetBase") || isA(o, "QDockWidget"); }

    static QList<QWidget *> windows()
    {
        QList<QWidget *> all;
        const auto tops = QApplication::topLevelWidgets();
        for (QWidget *w : tops) {
            if (w->isVisible() && !ours(w) && w->windowType() != Qt::ToolTip && !isA(w, "QMenu")) {
                all << w;
            }
        }
        return all;
    }

    // Every section there is, also one that is behind others or closed.
    QMap<QString, QWidget *> sections() const
    {
        QMap<QString, QWidget *> all;
        const auto every = QApplication::allWidgets();
        for (QWidget *w : every) {
            if (isDock(w) && !ours(w) && !clean(w->windowTitle()).isEmpty()) {
                all.insert(clean(w->windowTitle()), w);
            }
        }
        return all;
    }

    static QWidget *popup() { return qobject_cast<QMenu *>(QApplication::activePopupWidget()); }

    // What is in front: an open menu, a dialog that has to be answered first, the section asked for.
    QList<QWidget *> scope() const
    {
        if (QWidget *m = popup()) {
            return {m};
        }
        if (QWidget *d = QApplication::activeModalWidget()) {
            return {d};
        }
        if (m_section && m_section->isVisible()) {
            return {m_section};
        }
        return windows();
    }

    QList<Control> controls(const QList<QWidget *> &in) const
    {
        QList<Control> all;
        for (QWidget *w : in) {
            walk(w, all);
        }
        distinguish(all);
        return all;
    }

    // Brings a section to the front, as a click on its tab or a look into the View menu does.
    bool bring(const QString &name, QString *error)
    {
        const auto all = sections();
        QWidget *dock = nullptr;
        for (auto d = all.cbegin(); d != all.cend() && !dock; ++d) {
            dock = same(d.key(), name) || same(d.value()->objectName(), name) ? d.value() : nullptr;
        }
        for (auto d = all.cbegin(); d != all.cend() && !dock; ++d) {
            dock = d.key().contains(name, Qt::CaseInsensitive) ? d.value() : nullptr;
        }
        if (!dock) {
            const auto open = windows();
            for (QWidget *w : open) {
                if (!qobject_cast<QMainWindow *>(w) && clean(w->windowTitle()).contains(name, Qt::CaseInsensitive)) {
                    m_section = w;
                    w->raise();
                    return true;
                }
            }
            *error = s("Kdenlive has no section called \"%1\". It has: %2.").arg(name, QStringList(all.keys()).join(s(", ")));
            return false;
        }
        m_section = dock;
        const QString title = clean(dock->windowTitle());
        if (dock->isVisible()) {
            m_crew->touch(who(), dock, QPoint(dock->width() / 2, qMin(40, dock->height() / 2)), title);
            return true;
        }
        const auto bars = QApplication::allWidgets();
        for (QWidget *w : bars) {
            auto *t = qobject_cast<QTabBar *>(w);
            for (int i = 0; t && t->isVisible() && i < t->count(); ++i) {
                if (same(clean(t->tabText(i)), title)) {
                    const QPoint at = t->tabRect(i).center();
                    m_crew->touch(who(), t, at, title);
                    m_crew->press(who());
                    t->setCurrentIndex(i);
                    if (!dock->isVisible()) {
                        tap(t, at);
                    }
                    return true;
                }
            }
        }
        // It is closed. Kdenlive's own switch for it opens it again.
        m_opened = true;
        QAction *a = command(title);
        if (a && a->isCheckable() && !a->isChecked()) {
            a->trigger();
        } else {
            dock->show();
            dock->raise();
        }
        return true;
    }

    void shut()
    {
        QAction *a = m_section ? command(clean(m_section->windowTitle())) : nullptr;
        if (a && a->isCheckable() && a->isChecked() && m_section->isVisible()) {
            a->trigger();
        } else if (m_section) {
            m_section->close();
        }
    }

    // A command in the menus: by its way ("View > Audio Mixer") or by its name alone.
    QAction *command(const QString &path, bool exact = false, QStringList *all = nullptr) const
    {
        QMainWindow *w = mainWindow();
        QMenuBar *bar = w ? w->menuBar() : nullptr;
        if (!bar) {
            return nullptr;
        }
        QStringList way;
        const auto parts = path.split(QRegularExpression(s("\\s*(>|\u2192|\u25b8)\\s*")), Qt::SkipEmptyParts);
        for (const QString &x : parts) {
            way << clean(x);
        }
        QAction *hit = nullptr;
        std::function<void(const QList<QAction *> &, QStringList, int)> look = [&](const QList<QAction *> &in, const QStringList &before, int deep) {
            for (QAction *a : in) {
                if ((hit && !all) || a->isSeparator() || !a->isVisible()) {
                    continue;
                }
                const QString name = clean(a->text());
                const QStringList here = before + QStringList{name};
                if (all) {
                    if (!a->menu() && here.join(QLatin1Char(' ')).contains(path, Qt::CaseInsensitive)) {
                        const QString keys = a->shortcut().toString(QKeySequence::NativeText);
                        *all << here.join(s(" > ")) + (keys.isEmpty() ? QString() : s(" (%1)").arg(keys)) + (a->isEnabled() ? QString() : s(" (not available now)"));
                    }
                } else if (way.size() == 1 ? same(name, way.first()) && !a->menu() : ends(here, way, exact)) {
                    hit = a;
                    return;
                }
                if (a->menu() && deep < 5) {
                    if (!all && way.size() > 1 && same(name, way.value(int(before.size())))) {
                        QMetaObject::invokeMethod(a->menu(), "aboutToShow"); // some are filled only then
                    }
                    look(a->menu()->actions(), here, deep + 1);
                }
            }
        };
        look(bar->actions(), {}, 0);
        return hit;
    }

    static bool ends(const QStringList &here, const QStringList &way, bool)
    {
        if (here.size() != way.size()) {
            return false;
        }
        for (int i = 0; i < way.size(); ++i) {
            if (!same(here[i], way[i])) {
                return false;
            }
        }
        return true;
    }

    // ---------------------------------------------------------------- finding one thing

    // What each step can sensibly be done to, where a name alone means several things.
    static bool suits(const QString &verb, const QString &kind)
    {
        static const QStringList values{s("list"), s("number"), s("slider"), s("field"), s("text"), s("tick box")};
        static const QStringList clicks{s("button"), s("tick box"), s("choice button"), s("tab"), s("row"), s("menu entry")};
        return verb == s("set") || verb == s("type") ? values.contains(kind) : verb == s("click") ? clicks.contains(kind) : true;
    }

    bool target(const QJsonValue &v, Control *c, QString *error, const QString &verb = QString())
    {
        // By place, in the last picture this helper got.
        if (v.isArray()) {
            const Seen seen = m_seen.value(who());
            QWidget *top = seen.widget;
            const QJsonArray at = v.toArray();
            if (!top || !top->isVisible() || at.size() < 2) {
                *error = s("Take a picture first (see: true). A place is [x, y] in its pixels.");
                return false;
            }
            const QPoint p(qRound(at.at(0).toDouble() / seen.scale), qRound(at.at(1).toDouble() / seen.scale));
            if (!top->rect().contains(p)) {
                *error = s("That place is outside the picture.");
                return false;
            }
            QWidget *w = top->childAt(p);
            w = w ? w : top;
            if (ours(w)) {
                *error = s("That place is in the user's chat with Claude, which is theirs alone.");
                return false;
            }
            *c = Control();
            c->widget = w;
            c->kind = s("place");
            c->name = sectionOf(w).isEmpty() ? s("the window") : sectionOf(w);
            c->value = s("[%1, %2]").arg(at.at(0).toInt()).arg(at.at(1).toInt());
            c->spot = w->mapFrom(top, p);
            return true;
        }
        const QString t = v.isDouble() ? QString::number(v.toInt()) : v.toString().trimmed();
        static const QRegularExpression clip(s("^#(\\d+)$"));
        if (const auto m = clip.match(t); m.hasMatch()) {
            *c = Control();
            c->clip = m.captured(1).toInt();
            c->widget = m_crew->clip(c->clip, &c->spot);
            c->kind = s("clip");
            c->name = t;
            if (!c->widget) {
                *error = s("There is no clip %1 on the timeline that is open.").arg(t);
            }
            return c->widget;
        }
        static const QRegularExpression ref(s("^\\[?(\\d+)\\]?$"));
        if (const auto m = ref.match(t); m.hasMatch() && m_known.contains(m.captured(1).toInt())) {
            *c = m_known.value(m.captured(1).toInt());
            if (!c->widget || !c->widget->isVisible() || (c->kind == s("row") && !c->row.isValid()) || (c->kind == s("menu entry") && !c->entry)) {
                *error = s("[%1] is not there any more. Look again.").arg(m.captured(1));
                return false;
            }
            return usable(*c, error);
        }
        if (t.isEmpty()) {
            *error = s("Say what to use: its name, or its number from the list.");
            return false;
        }
        const QList<QWidget *> in = scope();
        const QList<Control> all = controls(in);
        QList<Control> hits;
        for (int round = 0; round < 3 && hits.isEmpty(); ++round) {
            for (const Control &x : all) {
                if (x.kind == s("words")) {
                    continue;
                }
                const bool yes = round == 0 ? same(x.name, t) : round == 1 ? same(x.name.section(s(": "), -1), t) || (x.kind == s("row") && same(x.name.section(s(" \u00b7 "), 0, 0), t)) : x.name.contains(t, Qt::CaseInsensitive);
                if (yes) {
                    hits << x;
                }
            }
        }
        if (hits.isEmpty()) {
            for (QWidget *w : in) {
                inLists(w, t, hits, 6);
            }
        }
        if (hits.isEmpty()) { // "text", where there is only one
            std::copy_if(all.cbegin(), all.cend(), std::back_inserter(hits), [&t](const Control &x) { return same(x.kind, t); });
        }
        if (hits.size() > 1) {
            QList<Control> fit;
            std::copy_if(hits.cbegin(), hits.cend(), std::back_inserter(fit), [&verb](const Control &x) { return suits(verb, x.kind); });
            hits = fit.isEmpty() ? hits : fit;
        }
        if (hits.size() == 2 && hits[0].name == hits[1].name && hits[0].kind == s("slider") && hits[1].kind == s("number")) {
            hits.removeFirst(); // one value, shown twice
        }
        if (hits.isEmpty()) {
            *error = s("There is nothing called \"%1\" %2.").arg(t, in.size() == 1 && !qobject_cast<QMainWindow *>(in.first()) ? s("in \"%1\"").arg(clean(in.first()->windowTitle())) : s("in the window"));
            QStringList near;
            const auto parts = bare(t.section(QLatin1Char('>'), -1)).split(QLatin1Char(' '), Qt::SkipEmptyParts);
            for (int i = int(parts.size()) - 1; i >= 0 && near.isEmpty(); --i) {
                if (parts[i].size() > 3) {
                    command(parts[i], false, &near);
                }
            }
            if (!near.isEmpty()) {
                *error += s(" Menu commands that come close: %1.").arg(near.mid(0, 6).join(s("; ")));
            }
            return false;
        }
        if (hits.size() > 1) {
            QStringList some;
            for (const Control &x : std::as_const(hits)) {
                if (some.size() < 8) {
                    some << s("[%1] %2 \"%3\"%4").arg(number(x)).arg(x.kind, x.name, x.value.isEmpty() ? QString() : s(" (%1)").arg(x.value));
                }
            }
            *error = s("\"%1\" can mean: %2. Use the number.").arg(t, some.join(s(", ")));
            return false;
        }
        *c = hits.first();
        return usable(*c, error);
    }

    static bool usable(const Control &c, QString *error)
    {
        const bool on = c.entry ? c.entry->isEnabled() : c.widget && c.widget->isEnabled();
        if (!on) {
            *error = s("\"%1\" is there but cannot be used right now (it is greyed out).").arg(c.name);
        }
        return on;
    }

    // Rows that are scrolled away or folded in.
    void inLists(QWidget *root, const QString &t, QList<Control> &hits, int most) const
    {
        QList<QAbstractItemView *> views = root->findChildren<QAbstractItemView *>();
        if (auto *v = qobject_cast<QAbstractItemView *>(root)) {
            views << v;
        }
        for (QAbstractItemView *v : std::as_const(views)) {
            if (!v->model() || !v->isVisible() || ours(v) || qobject_cast<QHeaderView *>(v)) {
                continue;
            }
            const QModelIndex start = v->model()->index(0, 0, v->rootIndex());
            const auto found = v->model()->match(start, Qt::DisplayRole, t, most, Qt::MatchContains | Qt::MatchRecursive);
            for (const QModelIndex &i : found) {
                if (hits.size() < most) {
                    hits << rowOf(v, i);
                }
            }
        }
    }

    // ---------------------------------------------------------------- using it

    static void mouse(QWidget *w, QEvent::Type type, const QPointF &at, Qt::MouseButton b, Qt::MouseButtons held)
    {
        const QPointF global = w->mapToGlobal(at);
        QMouseEvent e(type, at, w->window()->mapFromGlobal(global), global, b, held, Qt::NoModifier);
        QApplication::sendEvent(w, &e);
    }

    static void tap(QWidget *w, const QPointF &at, Qt::MouseButton b = Qt::LeftButton, bool twice = false)
    {
        const QPointer<QWidget> alive(w);
        const auto once = [&](QEvent::Type down) {
            if (alive) {
                mouse(w, down, at, b, b);
            }
            if (alive) {
                mouse(w, QEvent::MouseButtonRelease, at, b, Qt::NoButton);
            }
        };
        for (QWidget *f = w; f && b == Qt::LeftButton; f = f->isWindow() ? nullptr : f->parentWidget()) {
            if (f->isEnabled() && (f->focusPolicy() & Qt::ClickFocus) == Qt::ClickFocus) {
                f->setFocus(Qt::MouseFocusReason);
                break;
            }
        }
        mouse(w, QEvent::MouseMove, at, Qt::NoButton, Qt::NoButton);
        once(QEvent::MouseButtonPress);
        if (twice) {
            once(QEvent::MouseButtonDblClick);
        }
        if (alive && b == Qt::RightButton) {
            QContextMenuEvent e(QContextMenuEvent::Mouse, at.toPoint(), w->mapToGlobal(at.toPoint()));
            QApplication::sendEvent(w, &e);
        }
    }

    // The widget that takes the click, and where in it.
    QWidget *surface(const Control &c, QPoint *at) const
    {
        QWidget *w = c.widget;
        if (c.clip >= 0) {
            m_crew->clip(c.clip, at);
            return w;
        }
        if (auto *v = qobject_cast<QAbstractItemView *>(w); v && c.row.isValid()) {
            if (auto *tree = qobject_cast<QTreeView *>(v)) {
                const bool slow = tree->isAnimated();
                tree->setAnimated(false); // or the row is not yet where it says it is
                for (QModelIndex up = QModelIndex(c.row).parent(); up.isValid() && up != v->rootIndex(); up = up.parent()) {
                    tree->expand(up);
                }
                tree->setAnimated(slow);
            }
            v->scrollTo(c.row);
            const QRect r = v->visualRect(c.row).intersected(v->viewport()->rect());
            *at = QPoint(r.left() + qMin(r.width() / 2, 60), r.center().y());
            return v->viewport();
        }
        for (QWidget *up = w->parentWidget(); up; up = up->parentWidget()) {
            if (auto *area = qobject_cast<QScrollArea *>(up); area && area->widget() && area->widget()->isAncestorOf(w)) {
                area->ensureWidgetVisible(w, 10, 10);
            }
        }
        if (c.entry) {
            *at = static_cast<QMenu *>(w)->actionGeometry(c.entry).center();
        } else if (c.tab >= 0) {
            *at = static_cast<QTabBar *>(w)->tabRect(c.tab).center();
        } else if (c.spot.x() >= 0) {
            *at = c.spot;
        } else if (isA(w, "QCheckBox") || isA(w, "QRadioButton")) {
            *at = QPoint(qMin(9, w->width() / 2), w->height() / 2);
        } else {
            *at = w->rect().center();
        }
        return w;
    }

    static QString now(const Control &c)
    {
        QWidget *w = c.widget;
        if (!w) {
            return {};
        }
        if (auto *b = qobject_cast<QAbstractButton *>(w)) {
            return b->isCheckable() ? onOff(b->isChecked()) : QString();
        }
        if (auto *b = qobject_cast<QComboBox *>(w)) {
            return clean(b->currentText());
        }
        if (auto *b = qobject_cast<QAbstractSpinBox *>(w)) {
            return b->text();
        }
        if (auto *b = qobject_cast<QAbstractSlider *>(w)) {
            return QString::number(b->value());
        }
        if (auto *e = qobject_cast<QLineEdit *>(w)) {
            return clean(e->text(), 200);
        }
        if (auto *v = qobject_cast<QAbstractItemView *>(w); v && c.row.isValid() && v->selectionModel()) {
            const QVariant tick = c.row.data(Qt::CheckStateRole);
            return tick.isValid() ? onOff(tick.toInt() == Qt::Checked) : v->selectionModel()->isSelected(c.row) ? s("selected") : QString();
        }
        return isA(w, "QTextEdit") || isA(w, "QPlainTextEdit") ? elideText(textOf(w), 200) : QString();
    }

    static void signal(QObject *o, const char *name) { QMetaObject::invokeMethod(o, name); }

    // As if the user had done it: the parts of Kdenlive that listen for that hear it too.
    static QString put(const Control &c, const QJsonValue &to)
    {
        QWidget *w = c.widget;
        const QString text = to.isString() ? to.toString() : to.isBool() ? onOff(to.toBool()) : QString::number(to.toDouble(), 'g', 12);
        if (auto *b = qobject_cast<QAbstractButton *>(w)) {
            if (!b->isCheckable()) {
                return s("\"%1\" is a plain button; click it.").arg(c.name);
            }
            static const QStringList yes{s("on"), s("true"), s("yes"), s("1")};
            if (b->isChecked() != yes.contains(text.toLower())) {
                b->click();
            }
            return {};
        }
        if (auto *b = qobject_cast<QGroupBox *>(w)) {
            b->setChecked(text != s("off") && text != s("0"));
            signal(b, "clicked");
            return {};
        }
        if (auto *b = qobject_cast<QComboBox *>(w)) {
            int hit = -1;
            for (int round = 0; round < 2 && hit < 0; ++round) {
                for (int i = 0; i < b->count() && hit < 0; ++i) {
                    const QString x = clean(b->itemText(i));
                    hit = (round == 0 ? same(x, text) : x.contains(text, Qt::CaseInsensitive)) ? i : -1;
                }
            }
            if (hit < 0 && b->isEditable()) {
                b->setEditText(text);
                signal(b->lineEdit(), "returnPressed");
                signal(b->lineEdit(), "editingFinished");
                return {};
            }
            if (hit < 0) {
                QStringList some;
                for (int i = 0; i < b->count() && i < 40; ++i) {
                    some << clean(b->itemText(i), 40);
                }
                return s("\"%1\" has no \"%2\". It has: %3.").arg(c.name, text, some.join(s(", ")));
            }
            b->setCurrentIndex(hit);
            QMetaObject::invokeMethod(b, "activated", Q_ARG(int, hit));
            QMetaObject::invokeMethod(b, "textActivated", Q_ARG(QString, b->itemText(hit)));
            return {};
        }
        if (auto *b = qobject_cast<QAbstractSlider *>(w)) {
            const int v = qRound(text.toDouble());
            if (v < b->minimum() || v > b->maximum()) {
                return s("\"%1\" only goes from %2 to %3.").arg(c.name).arg(b->minimum()).arg(b->maximum());
            }
            b->setSliderDown(true);
            b->setSliderPosition(v);
            b->setSliderDown(false);
            return {};
        }
        if (auto *b = qobject_cast<QAbstractSpinBox *>(w)) {
            b->selectAll();
            keys(b, text);
            stroke(b, Qt::Key_Return);
            return {};
        }
        if (auto *e = qobject_cast<QLineEdit *>(w)) {
            e->selectAll();
            if (text.isEmpty()) {
                e->del();
            } else {
                e->insert(text);
            }
            signal(e, "editingFinished");
            return {};
        }
        if (auto *p = qobject_cast<QPlainTextEdit *>(w)) {
            p->selectAll();
            p->insertPlainText(text);
            return {};
        }
        if (auto *t = qobject_cast<QTextEdit *>(w)) {
            t->selectAll();
            t->insertPlainText(text);
            return {};
        }
        if (auto *v = qobject_cast<QAbstractItemView *>(w); v && c.row.isValid() && c.row.data(Qt::CheckStateRole).isValid()) {
            v->model()->setData(c.row, text == s("off") ? Qt::Unchecked : Qt::Checked, Qt::CheckStateRole);
            return {};
        }
        return s("\"%1\" has no value to set; click or drag it.").arg(c.name);
    }

    static void stroke(QWidget *w, int key, Qt::KeyboardModifiers mods = Qt::NoModifier, const QString &text = QString())
    {
        const QPointer<QWidget> alive(w);
        QKeyEvent down(QEvent::KeyPress, key, mods, text);
        QApplication::sendEvent(w, &down);
        if (alive) {
            QKeyEvent up(QEvent::KeyRelease, key, mods, text);
            QApplication::sendEvent(w, &up);
        }
    }

    static void keys(QWidget *w, const QString &text)
    {
        const QPointer<QWidget> alive(w);
        for (const QChar &ch : text) {
            if (alive) {
                stroke(w, ch == QLatin1Char('\n') ? int(Qt::Key_Return) : int(ch.toUpper().unicode()), Qt::NoModifier, QString(ch));
            }
        }
    }

    // Every command with these keys, wherever Kdenlive keeps it.
    static QList<QAction *> bound(const QKeySequence &keys)
    {
        QList<QAction *> hits;
        const auto take = [&](const QList<QAction *> &all) {
            for (QAction *a : all) {
                if (a->shortcuts().contains(keys) && !hits.contains(a)) {
                    hits << a;
                }
            }
        };
        if (QMainWindow *w = mainWindow()) {
            take(w->findChildren<QAction *>());
            const auto widgets = w->findChildren<QWidget *>();
            for (QWidget *x : widgets) {
                take(x->actions());
            }
            take(w->actions());
        }
        return hits;
    }

    // A shortcut does what Kdenlive has it for; any other key goes to what has the focus.
    static QString shortcut(const QString &keysText)
    {
        const QKeySequence keys(keysText);
        if (keys.isEmpty() || keys[0].key() == Qt::Key_unknown) {
            return s("\"%1\" is not a key. Write it like Ctrl+Shift+E, Space or F2.").arg(keysText);
        }
        const QList<QAction *> commands = bound(keys);
        if (std::any_of(commands.cbegin(), commands.cend(), [](const QAction *a) { return leaves(a); })) {
            return s("Closing Kdenlive is for the user to do.");
        }
        QWidget *front = popup() ? popup() : QApplication::activeModalWidget();
        QWidget *focus = QApplication::focusWidget();
        const bool typing = focus && !ours(focus) && (qobject_cast<QLineEdit *>(focus) || qobject_cast<QAbstractSpinBox *>(focus) || isA(focus, "QTextEdit") || isA(focus, "QPlainTextEdit"));
        if (!front && (!typing || keys[0].keyboardModifiers() & (Qt::ControlModifier | Qt::AltModifier))) {
            for (QAction *a : commands) {
                if (a->isEnabled()) {
                    a->trigger();
                    return {};
                }
            }
        }
        QWidget *to = popup() ? popup() : focus && !ours(focus) ? focus : front ? front : mainWindow();
        const int k = keys[0].key();
        stroke(to, k, keys[0].keyboardModifiers(), k >= Qt::Key_Space && k < 0x7f && !(keys[0].keyboardModifiers() & Qt::ControlModifier) ? QString(QChar(k)).toLower() : QString());
        return {};
    }

    // Closing Kdenlive ends this chat too, so that stays with the user.
    static bool leaves(const QAction *a) { return a && (a->objectName() == s("file_quit") || a->menuRole() == QAction::QuitRole); }

    // ---------------------------------------------------------------- one request after the other

    QString who() const { return m_jobs.isEmpty() ? QString() : m_jobs.first().who; }

    void begin()
    {
        if (m_busy || m_jobs.isEmpty()) {
            return;
        }
        m_busy = true;
        m_did = QJsonArray();
        m_section = nullptr;
        m_opened = false;
        m_waited = 0;
        QWidget *open = popup() ? popup() : QApplication::activeModalWidget();
        m_before = open;
        m_were = windows();
        m_typing = QApplication::focusWidget();
        qApp->installEventFilter(this);
        const QJsonObject ask = m_jobs.first().ask;
        const QString section = ask.value(s("section")).toString();
        if (!section.isEmpty()) {
            if (open) {
                end(s("\"%1\" is open and has to be answered or closed first.").arg(clean(open->windowTitle())), true);
                return;
            }
            QString error;
            if (!bring(section, &error)) {
                end(error);
                return;
            }
            later(FLIGHT + 60, [this]() { step(0); });
            return;
        }
        step(0);
    }

    void step(int n)
    {
        if (m_jobs.isEmpty()) {
            return;
        }
        const QJsonArray steps = m_jobs.first().ask.value(s("steps")).toArray();
        if (n >= steps.size()) {
            report();
            return;
        }
        if (QApplication::mouseButtons() != Qt::NoButton) { // the user is in the middle of something
            if (++m_waited > 60) {
                end(s("The user is holding a mouse button in Kdenlive. Try again in a moment."));
            } else {
                later(100, [this, n]() { step(n); });
            }
            return;
        }
        const QJsonObject o = steps.at(n).toObject();
        const auto next = [this, n]() { step(n + 1); };

        if (o.contains(s("key"))) {
            const QString k = o.value(s("key")).toString();
            m_did << s("pressed %1").arg(k);
            later(SETTLE + 60, next);
            const QString error = shortcut(k);
            if (!error.isEmpty()) {
                fail(error);
            }
            return;
        }
        if (o.contains(s("wait"))) {
            later(qBound(0, int(o.value(s("wait")).toDouble() * 1000), 10000), next);
            return;
        }

        static const QStringList verbs{s("click"), s("double"), s("right"), s("set"), s("type"), s("drag"), s("scroll")};
        QString verb;
        for (const QString &v : verbs) {
            verb = verb.isEmpty() && o.contains(v) ? v : verb;
        }
        if (verb.isEmpty()) {
            end(s("Step %1 has nothing to do. Steps: %2, key, wait.").arg(n + 1).arg(verbs.join(s(", "))));
            return;
        }
        QJsonValue what = o.value(verb);
        if (verb == s("type")) {
            what = o.value(s("into"));
            if (what.isUndefined()) { // into whatever has the focus
                QWidget *f = QApplication::focusWidget();
                if (!f || ours(f)) {
                    end(s("Say where to type: into."));
                    return;
                }
                Control c;
                c.widget = f;
                c.name = nameOf(f).isEmpty() ? s("the open field") : nameOf(f);
                m_known.insert(++m_last, c);
                what = m_last;
            }
        }
        if (verb == s("click") && what.isString()) {
            if (QAction *a = what.toString().contains(QLatin1Char('>')) || !exists(what.toString()) ? command(what.toString()) : nullptr) {
                run(a, what.toString(), next);
                return;
            }
        }
        Control c;
        QString error;
        if (!target(what, &c, &error, verb)) {
            end(error, true);
            return;
        }
        QPoint at;
        QPointer<QWidget> w = surface(c, &at);
        const QString kind = c.kind == s("place") || c.kind.isEmpty() ? QString() : c.kind + QLatin1Char(' ');
        const QString name = c.kind == s("place") ? s("%1 in \"%2\"").arg(c.value, c.name) : s("\"%1\"").arg(c.name);
        const QString say = (verb == s("set") ? s("setting ") : verb == s("type") ? s("typing in ") : verb == s("drag") ? s("dragging ") : verb == s("scroll") ? s("scrolling ") : QString()) + c.name;
        m_crew->touch(who(), w, at, say);
        later(FLIGHT, [this, o, verb, c, w, at, kind, name, say, next]() mutable {
            if (!w || !w->isVisible() || (c.kind == s("row") && !c.row.isValid())) {
                end(s("%1 went away before it could be used.").arg(name));
                return;
            }
            surface(c, &at); // things may have moved in the meantime
            m_crew->touch(who(), w, at, say, 60);
            m_crew->press(who());
            if (verb == s("drag")) {
                drag(o, w, at, name, next);
                return;
            }
            // Whatever comes next is planned before the click: the click itself may only return
            // when the dialog it opens has been closed again.
            const int did = int(m_did.size());
            m_did << (verb == s("click") ? s("clicked ") : verb == s("double") ? s("double-clicked ") : verb == s("right") ? s("right-clicked ") : verb == s("set") ? s("set ") : verb == s("type") ? s("typed into ") : s("scrolled ")) + kind + name;
            later(SETTLE, [this, c, did, next]() {
                const QString is = now(c);
                if (!is.isEmpty() && did < m_did.size()) {
                    m_did[did] = m_did.at(did).toString() + s(" (now %1)").arg(is);
                }
                next();
            });
            plainDialogs();
            QString wrong;
            if (verb == s("click")) {
                if (leaves(c.entry)) {
                    wrong = s("Closing Kdenlive is for the user to do.");
                } else {
                    tap(w, at);
                }
            } else if (verb == s("double")) {
                tap(w, at, Qt::LeftButton, true);
            } else if (verb == s("right")) {
                tap(w, at, Qt::RightButton);
            } else if (verb == s("set")) {
                wrong = put(c, o.value(s("to")));
            } else if (verb == s("type")) {
                QWidget *f = c.widget;
                f->setFocus();
                keys(f, o.value(s("type")).toString());
                if (o.value(s("enter")).toBool()) {
                    stroke(f, Qt::Key_Return);
                }
            } else {
                const double by = o.value(s("by")).toDouble(3);
                const QPointF p(at);
                QWheelEvent e(p, w->mapToGlobal(p), QPoint(), QPoint(0, int(-120 * by)), Qt::NoButton, Qt::NoModifier, Qt::NoScrollPhase, false);
                QApplication::sendEvent(w, &e);
            }
            if (!wrong.isEmpty()) {
                fail(wrong);
            }
        });
    }

    // Kdenlive's own file dialog instead of the system's, as long as it is Claude who opens it.
    static void plainDialogs()
    {
        QCoreApplication::setAttribute(Qt::AA_DontUseNativeDialogs, true);
        QTimer::singleShot(1500, qApp, []() { QCoreApplication::setAttribute(Qt::AA_DontUseNativeDialogs, false); });
    }

    bool exists(const QString &name) const
    {
        const auto all = controls(scope());
        for (const Control &c : all) {
            if (c.kind != s("words") && (same(c.name, name) || same(c.name.section(s(": "), -1), name))) {
                return true;
            }
        }
        return false;
    }

    void run(QAction *a, const QString &name, const std::function<void()> &next)
    {
        if (!a->isEnabled() || leaves(a)) {
            end(leaves(a) ? s("Closing Kdenlive is for the user to do.") : s("The command \"%1\" is not available right now.").arg(name), true);
            return;
        }
        QMenuBar *bar = mainWindow()->menuBar();
        const auto tops = bar->actions();
        const QString first = clean(name.section(QLatin1Char('>'), 0, 0));
        QPoint at = bar->rect().center();
        for (QAction *t : tops) {
            if (same(clean(t->text()), first)) {
                at = bar->actionGeometry(t).center();
            }
        }
        m_crew->touch(who(), bar, at, clean(a->text()));
        const QPointer<QAction> act(a);
        later(FLIGHT, [this, act, next]() {
            m_crew->press(who());
            if (!act) {
                end(s("That command went away."));
                return;
            }
            const int did = int(m_did.size());
            m_did << s("ran the command \"%1\"").arg(clean(act->text()));
            later(SETTLE + 80, [this, act, did, next]() {
                if (act && act->isCheckable() && did < m_did.size()) {
                    m_did[did] = m_did.at(did).toString() + s(" (now %1)").arg(onOff(act->isChecked()));
                }
                next();
            });
            plainDialogs();
            act->trigger();
        });
    }

    void drag(const QJsonObject &o, const QPointer<QWidget> &w, const QPoint &from, const QString &name, const std::function<void()> &next)
    {
        QPoint to = from;
        QPointer<QWidget> there = w;
        if (o.contains(s("by"))) {
            const QJsonArray by = o.value(s("by")).toArray();
            to += QPoint(by.at(0).toInt(), by.at(1).toInt());
        } else {
            Control c;
            QString error;
            if (!target(o.value(s("to")), &c, &error)) {
                end(error);
                return;
            }
            there = surface(c, &to);
        }
        // From a list, such as the bin or the effects, it is the thing in the row that is taken along.
        auto *list = qobject_cast<QAbstractItemView *>(w->parentWidget());
        if (list && list->viewport() == w && list->dragEnabled()) {
            const QModelIndex row = list->indexAt(from);
            QMimeData *thing = row.isValid() ? list->model()->mimeData({row}) : nullptr;
            if (!thing) {
                end(s("There is nothing there that can be dragged."));
                return;
            }
            thing->setParent(this);
            m_crew->touch(who(), there, to, s("bringing %1").arg(rowText(row)));
            later(FLIGHT + 60, [this, there, to, thing, name, next]() { drop(there, to, thing, 0, name, next); });
            return;
        }
        to = w->mapFromGlobal(there->mapToGlobal(to));
        // While the hand of a helper pulls, nothing may start a drag of the system: that waits for
        // the user's own mouse.
        m_threshold = QApplication::startDragDistance();
        QApplication::setStartDragDistance(1000000);
        mouse(w, QEvent::MouseMove, from, Qt::NoButton, Qt::NoButton);
        mouse(w, QEvent::MouseButtonPress, from, Qt::LeftButton, Qt::LeftButton);
        pull(w, from, to, 1, name, next);
    }

    void pull(const QPointer<QWidget> &w, const QPoint &from, const QPoint &to, int n, const QString &name, const std::function<void()> &next)
    {
        constexpr int STEPS = 14;
        later(16, [this, w, from, to, n, name, next]() {
            if (!w) {
                QApplication::setStartDragDistance(m_threshold);
                end(s("%1 went away while it was being dragged.").arg(name));
                return;
            }
            const QPointF at = QPointF(from) + QPointF(to - from) * n / double(STEPS);
            m_crew->touch(who(), w, at.toPoint(), QString(), 1);
            mouse(w, QEvent::MouseMove, at, Qt::NoButton, Qt::LeftButton);
            if (n < STEPS) {
                pull(w, from, to, n + 1, name, next);
                return;
            }
            m_did << s("dragged %1").arg(name);
            later(SETTLE, next);
            mouse(w, QEvent::MouseButtonRelease, at, Qt::LeftButton, Qt::NoButton);
            QApplication::setStartDragDistance(m_threshold);
        });
    }
    int m_threshold{10};

    // Over the place, a few small moves as a hand makes them, and let go.
    void drop(const QPointer<QWidget> &w, const QPoint &at, QMimeData *thing, int n, const QString &name, const std::function<void()> &next)
    {
        constexpr Qt::DropActions all = Qt::CopyAction | Qt::MoveAction | Qt::LinkAction;
        constexpr int MOVES = 5;
        if (!w) {
            thing->deleteLater();
            end(s("The place to drop %1 went away.").arg(name));
            return;
        }
        if (n == 0) {
            QDragEnterEvent e(at - QPoint(MOVES, 0), all, thing, Qt::LeftButton, Qt::NoModifier);
            QApplication::sendEvent(w, &e);
            if (!e.isAccepted()) {
                thing->deleteLater();
                end(s("%1 cannot be dropped there.").arg(name));
                return;
            }
        } else if (n <= MOVES) {
            QDragMoveEvent e(at - QPoint(MOVES - n, 0), all, thing, Qt::LeftButton, Qt::NoModifier);
            QApplication::sendEvent(w, &e);
        } else {
            m_crew->press(who());
            m_did << s("dragged %1").arg(name);
            later(SETTLE, next);
            QDropEvent e(QPointF(at), all, thing, Qt::LeftButton, Qt::NoModifier);
            QApplication::sendEvent(w, &e);
            thing->deleteLater();
            return;
        }
        later(30, [this, w, at, thing, n, name, next]() { drop(w, at, thing, n + 1, name, next); });
    }

    // ---------------------------------------------------------------- the answer

    void fail(const QString &error)
    {
        if (!m_did.isEmpty()) {
            m_did.removeLast();
        }
        end(error);
    }

    void end(const QString &error, bool look = false)
    {
        QJsonObject o{{s("error"), error}};
        if (!m_did.isEmpty()) {
            o.insert(s("did"), m_did);
        }
        if (look) {
            if (QWidget *f = popup() ? popup() : QApplication::activeModalWidget()) {
                o.insert(s("front"), front(f));
            }
        }
        answer(o);
    }

    QJsonObject front(QWidget *w)
    {
        return {{s("title"), qobject_cast<QMenu *>(w) ? s("a menu") : clean(w->windowTitle())}, {s("menu"), qobject_cast<QMenu *>(w) != nullptr}, {s("controls"), tell(controls({w}))}};
    }

    void report()
    {
        const QJsonObject ask = m_jobs.first().ask;
        const QString find = ask.value(s("find")).toString().trimmed();
        const bool see = ask.value(s("see")).toBool();
        const bool list = ask.contains(s("list")) ? ask.value(s("list")).toBool() : !see && !ask.contains(s("steps"));
        QJsonObject o;
        if (qEnvironmentVariableIsSet("HANDS_TREE") && find == s("!")) {
            std::function<void(QWidget *, int)> dump = [&dump](QWidget *w, int d) {
                fprintf(stderr, "TREE %*s%s '%s' %dx%d+%d+%d vis=%d track=%d cur=%d tip='%s' acc='%s'\n", d * 2, "", w->metaObject()->className(), qPrintable(w->objectName()), w->width(), w->height(), w->x(), w->y(), w->isVisible(), w->hasMouseTracking(), int(w->cursor().shape()), qPrintable(w->toolTip().left(50)), qPrintable(w->accessibleName()));
                const auto k = w->children();
                for (QObject *x : k) if (auto *y = qobject_cast<QWidget *>(x)) dump(y, d + 1);
            };
            for (QWidget *w : scope()) dump(w, 0);
        }
        if (see) {
            picture(o);
        }
        if (!m_did.isEmpty()) {
            o.insert(s("did"), m_did);
        }
        QWidget *open = popup() ? popup() : QApplication::activeModalWidget();
        if (!open) { // not every dialog has to be answered first
            const auto are = windows();
            for (QWidget *w : are) {
                if (!m_were.contains(w) && !qobject_cast<QMainWindow *>(w) && w != m_section) {
                    open = w;
                }
            }
        }
        if (!find.isEmpty()) {
            QJsonArray hits;
            const QList<QWidget *> in = scope();
            const QList<Control> all = controls(in);
            QList<Control> some;
            for (const Control &c : all) {
                if (c.name.contains(find, Qt::CaseInsensitive) || c.about.contains(find, Qt::CaseInsensitive)) {
                    some << c;
                }
            }
            for (QWidget *w : in) {
                QList<Control> more;
                inLists(w, find, more, 20);
                for (const Control &c : std::as_const(more)) {
                    const bool twice = std::any_of(some.cbegin(), some.cend(), [&c](const Control &x) { return x.widget == c.widget && x.row == c.row; });
                    if (!twice) {
                        some << c;
                    }
                }
            }
            o.insert(s("controls"), tell(some, 60));
            QStringList commands;
            command(find, false, &commands);
            o.insert(s("commands"), QJsonArray::fromStringList(commands.mid(0, 40)));
            QStringList parts;
            const auto names = sections();
            for (auto n = names.cbegin(); n != names.cend(); ++n) {
                if (n.key().contains(find, Qt::CaseInsensitive)) {
                    parts << n.key();
                }
            }
            o.insert(s("sections"), QJsonArray::fromStringList(parts));
        } else if (open && (open != m_before || list)) {
            o.insert(s("front"), front(open));
        } else if (m_section && list) {
            o.insert(s("front"), QJsonObject{{s("title"), clean(m_section->windowTitle())}, {s("section"), true}, {s("controls"), tell(controls({m_section}))}});
        } else if (list) {
            overview(o);
        }
        if (ask.value(s("close")).toBool()) {
            shut();
        } else if (m_opened) {
            o.insert(s("opened"), true);
        }
        answer(o);
    }

    void picture(QJsonObject &o)
    {
        QWidget *w = popup() ? popup() : QApplication::activeModalWidget() ? QApplication::activeModalWidget() : m_section ? m_section.data() : mainWindow();
        if (!w || !w->isVisible()) {
            return;
        }
        const double scale = qMin(1.0, 1400.0 / qMax(1, w->width()));
        QPixmap p = w->grab();
        p = p.scaled((QSizeF(w->size()) * scale).toSize(), Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
        m_seen.insert(who(), {w, scale});
        QByteArray bytes;
        QBuffer buffer(&bytes);
        buffer.open(QIODevice::WriteOnly);
        p.toImage().convertToFormat(QImage::Format_RGB888).save(&buffer, "JPG", 82);
        o.insert(s("picture"), QString::fromLatin1(bytes.toBase64()));
    }

    void overview(QJsonObject &o)
    {
        QJsonArray parts;
        const auto all = sections();
        for (auto n = all.cbegin(); n != all.cend(); ++n) {
            QWidget *w = n.value();
            const bool tabbed = !w->isVisible() && inTabs(n.key());
            parts << QJsonObject{{s("name"), n.key()}, {s("is"), w->isVisible() ? s("open") : tabbed ? s("behind") : s("closed")}};
        }
        o.insert(s("all"), parts);
        QStringList menus;
        if (QMainWindow *w = mainWindow()) {
            const auto tops = w->menuBar()->actions();
            for (QAction *a : tops) {
                if (a->isVisible() && !clean(a->text()).isEmpty()) {
                    menus << clean(a->text());
                }
            }
        }
        o.insert(s("menus"), QJsonArray::fromStringList(menus));
        QStringList others;
        const auto open = windows();
        for (QWidget *w : open) {
            if (!qobject_cast<QMainWindow *>(w) && !isDock(w) && !clean(w->windowTitle()).isEmpty()) {
                others << clean(w->windowTitle());
            }
        }
        o.insert(s("windows"), QJsonArray::fromStringList(others));
    }

    static bool inTabs(const QString &title)
    {
        const auto every = QApplication::allWidgets();
        for (QWidget *w : every) {
            auto *t = qobject_cast<QTabBar *>(w);
            for (int i = 0; t && t->isVisible() && i < t->count(); ++i) {
                if (same(clean(t->tabText(i)), title)) {
                    return true;
                }
            }
        }
        return false;
    }

    void answer(QJsonObject o)
    {
        const Job j = m_jobs.isEmpty() ? Job() : m_jobs.takeFirst();
        m_busy = false;
        ++m_turn;
        qApp->removeEventFilter(this);
        if (m_typing && m_typing->isVisible() && m_typing != QApplication::focusWidget() && !popup() && !QApplication::activeModalWidget()) {
            m_typing->setFocus();
        }
        if (j.from) {
            o.insert(s("reply"), j.ask.value(s("id")).toInt());
            j.from->write(QJsonDocument(o).toJson(QJsonDocument::Compact) + '\n');
            j.from->flush();
        }
        QTimer::singleShot(0, this, [this]() { begin(); });
    }
};
