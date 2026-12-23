// SPDX-License-Identifier: GPL-3.0-or-later
//
// Where the user writes: the box with its attachments and buttons, the list that opens on "/",
// and the sheet that slides over the conversation for connectors, models and earlier chats.

#pragma once

#include "talk.h"

#include <QBuffer>
#include <QClipboard>
#include <QFileInfo>
#include <QImageReader>
#include <QKeyEvent>
#include <QMimeData>
#include <QPlainTextEdit>
#include <QScrollArea>

// Something the user sends along: a picture Claude sees, or a file it is told the place of.
struct Thing
{
    QString name;
    QString path;
    QByteArray data; // for a picture
    QString media;
    QPixmap picture;

    static Thing of(const QImage &from, const QString &name, const QString &path = QString())
    {
        // Larger than this Claude does not see more, it only takes longer.
        const QImage i = from.width() > 1568 || from.height() > 1568 ? from.scaled(1568, 1568, Qt::KeepAspectRatio, Qt::SmoothTransformation) : from;
        Thing t;
        t.name = name;
        t.path = path;
        QBuffer b(&t.data);
        b.open(QIODevice::WriteOnly);
        const bool clear = i.hasAlphaChannel();
        i.save(&b, clear ? "PNG" : "JPG", clear ? -1 : 88);
        t.media = clear ? QStringLiteral("image/png") : QStringLiteral("image/jpeg");
        t.picture = QPixmap::fromImage(i.scaled(480, 480, Qt::KeepAspectRatio, Qt::SmoothTransformation));
        return t;
    }

    static Thing file(const QString &path)
    {
        const QFileInfo f(path);
        QImageReader r(path);
        if (r.canRead() && f.size() < 60 * 1024 * 1024) {
            r.setAutoTransform(true);
            const QImage i = r.read();
            if (!i.isNull()) {
                return of(i, f.fileName(), path);
            }
        }
        Thing t;
        t.name = f.fileName();
        t.path = path;
        return t;
    }
};

// ---------------------------------------------------------------- a list to pick from while typing

class Picker : public QWidget
{
public:
    struct Item
    {
        QString name;
        QString about;
    };
    std::function<void(const Item &)> picked;

    explicit Picker(QWidget *parent)
        : QWidget(parent)
    {
        setMouseTracking(true);
        hide();
    }

    void offer(const QList<Item> &items)
    {
        m_items = items.mid(0, 8);
        m_at = 0;
        setFixedHeight(int(m_items.size()) * RowHeight + 12);
        setVisible(!m_items.isEmpty());
        raise();
        update();
    }

    // The keys that belong to an open list.
    bool key(const QKeyEvent *e)
    {
        if (!isVisible()) {
            return false;
        }
        switch (e->key()) {
        case Qt::Key_Down:
        case Qt::Key_Up:
            m_at = (m_at + (e->key() == Qt::Key_Down ? 1 : int(m_items.size()) - 1)) % int(m_items.size());
            update();
            return true;
        case Qt::Key_Return:
        case Qt::Key_Enter:
        case Qt::Key_Tab:
            picked(m_items[m_at]);
            return true;
        case Qt::Key_Escape:
            hide();
            return true;
        default:
            return false;
        }
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(l.edge, 1));
        p.setBrush(l.raised);
        p.drawRoundedRect(QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5), 12, 12);
        for (int i = 0; i < m_items.size(); ++i) {
            const QRect row(6, 6 + i * RowHeight, width() - 12, RowHeight);
            if (i == m_at) {
                p.setPen(Qt::NoPen);
                p.setBrush(l.hover);
                p.drawRoundedRect(row, 7, 7);
            }
            p.setPen(l.text);
            const int w = qMin(fontMetrics().horizontalAdvance(m_items[i].name) + 3, row.width() * 6 / 10);
            p.drawText(QRect(row.left() + 8, row.top(), w, RowHeight), Qt::AlignVCenter, fontMetrics().elidedText(m_items[i].name, Qt::ElideRight, w));
            p.setPen(l.faint);
            const int room = row.width() - w - 30;
            p.drawText(QRect(row.left() + w + 20, row.top(), room, RowHeight), Qt::AlignVCenter, fontMetrics().elidedText(m_items[i].about.simplified(), Qt::ElideRight, room));
        }
    }
    void mouseMoveEvent(QMouseEvent *e) override
    {
        m_at = qBound(0, (int(e->position().y()) - 6) / RowHeight, int(m_items.size()) - 1);
        update();
    }
    void mousePressEvent(QMouseEvent *e) override
    {
        mouseMoveEvent(e);
        picked(m_items[m_at]);
    }

private:
    enum { RowHeight = 30 };
    QList<Item> m_items;
    int m_at{0};
};

// ---------------------------------------------------------------- the box

class Input : public QPlainTextEdit
{
public:
    std::function<void()> submit;
    std::function<bool(const QKeyEvent *)> before;     // an open list has the first say on a key
    std::function<bool(const QMimeData *)> takes;      // files and pictures, pasted or dropped
    std::function<void()> entered;

    explicit Input(QWidget *parent)
        : QPlainTextEdit(parent)
    {
        setObjectName(QStringLiteral("claude_chat_input"));
        setTabChangesFocus(true);
        setFrameShape(QFrame::NoFrame);
        setVerticalScrollBarPolicy(Qt::ScrollBarAsNeeded);
        setVerticalScrollBar(new Slim(this));
        setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        viewport()->setAutoFillBackground(false);
        document()->setDocumentMargin(2);
        QObject::connect(this, &QPlainTextEdit::textChanged, this, [this]() { fit(); });
        fit();
    }

    void fit()
    {
        const int lines = qBound(1, int(document()->size().height()), 9);
        const int h = lines * fontMetrics().lineSpacing() + 8;
        if (h != height()) {
            setFixedHeight(h);
        }
    }

protected:
    // Kdenlive's one-key shortcuts (space, x, i, o, delete…) must not fire while typing here.
    bool event(QEvent *e) override
    {
        if (e->type() == QEvent::ShortcutOverride) {
            const auto mods = static_cast<QKeyEvent *>(e)->modifiers() & ~(Qt::ShiftModifier | Qt::KeypadModifier);
            if (mods == Qt::NoModifier) {
                e->accept();
                return true;
            }
        }
        return QPlainTextEdit::event(e);
    }

    void keyPressEvent(QKeyEvent *e) override
    {
        if (before && before(e)) {
            return;
        }
        if ((e->key() == Qt::Key_Return || e->key() == Qt::Key_Enter) && !(e->modifiers() & Qt::ShiftModifier)) {
            submit();
            return;
        }
        if (e->key() == Qt::Key_Escape) { // back to the timeline and its shortcuts
            clearFocus();
            return;
        }
        QPlainTextEdit::keyPressEvent(e);
    }

    void resizeEvent(QResizeEvent *e) override
    {
        QPlainTextEdit::resizeEvent(e);
        fit();
    }

    void focusInEvent(QFocusEvent *e) override
    {
        QPlainTextEdit::focusInEvent(e);
        parentWidget()->update();
        if (entered) {
            entered();
        }
    }
    void focusOutEvent(QFocusEvent *e) override
    {
        QPlainTextEdit::focusOutEvent(e);
        parentWidget()->update();
    }

    bool canInsertFromMimeData(const QMimeData *m) const override { return m->hasImage() || m->hasUrls() || QPlainTextEdit::canInsertFromMimeData(m); }
    void insertFromMimeData(const QMimeData *m) override
    {
        if (!takes || !takes(m)) {
            QPlainTextEdit::insertFromMimeData(m);
        }
    }
};

class Composer : public QWidget
{
public:
    std::function<void(const QString &text, const QList<Thing> &things)> send;
    std::function<void()> stop;
    Input *input;
    IconButton *add;
    IconButton *tools;
    Pill *model;

    explicit Composer(QWidget *panel)
        : QWidget(panel)
        , m_picker(new Picker(panel))
    {
        setAcceptDrops(true);
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        auto *v = new QVBoxLayout(this);
        v->setContentsMargins(12, 10, 8, 7);
        v->setSpacing(5);
        m_shelf = new QWidget(this);
        m_shelf->hide();
        v->addWidget(m_shelf);
        input = new Input(this);
        v->addWidget(input);
        auto *h = new QHBoxLayout;
        h->setContentsMargins(0, 0, 0, 0);
        h->setSpacing(2);
        add = new IconButton(Icon::Plus, QStringLiteral("Add files, pictures, connectors and more"), this);
        add->setObjectName(QStringLiteral("claude_chat_add"));
        tools = new IconButton(Icon::Sliders, QStringLiteral("Connectors and plugins"), this);
        tools->setObjectName(QStringLiteral("claude_chat_tools"));
        model = new Pill(QString(), Pill::Quiet, this, true);
        model->setObjectName(QStringLiteral("claude_chat_model"));
        model->setToolTip(QStringLiteral("Which Claude, and how long it thinks"));
        m_go = new IconButton(Icon::Up, QStringLiteral("Send"), this, true);
        m_go->setObjectName(QStringLiteral("claude_chat_send"));
        h->addWidget(add);
        h->addWidget(tools);
        h->addStretch();
        h->addWidget(model);
        h->addSpacing(4);
        h->addWidget(m_go);
        v->addLayout(h);

        input->submit = [this]() { submit(); };
        input->before = [this](const QKeyEvent *e) { return m_picker->key(e); };
        input->takes = [this](const QMimeData *m) { return take(m); };
        QObject::connect(input, &QPlainTextEdit::textChanged, this, [this]() {
            suggest();
            settle();
        });
        QObject::connect(m_go, &QAbstractButton::clicked, this, [this]() { m_stops ? stop() : submit(); });
        m_picker->picked = [this](const Picker::Item &i) {
            m_picker->hide();
            input->setPlainText(i.name + QLatin1Char(' '));
            input->moveCursor(QTextCursor::End);
            input->setFocus();
        };
        settle();
    }

    void busy(bool on)
    {
        m_busy = on;
        settle();
    }

    void commands(const QList<Picker::Item> &all) { m_commands = all; }

    void attach(const Thing &t)
    {
        m_things << t;
        auto *c = new Chip(t.name, t.picture, m_shelf);
        c->remove = [this, c]() {
            const int i = int(m_chips.indexOf(c));
            m_chips.removeAt(i);
            m_things.removeAt(i);
            c->deleteLater();
            shelve();
        };
        c->show();
        m_chips << c;
        shelve();
        input->setFocus();
    }

    // Commands and skills, as if "/" had been typed.
    void slash()
    {
        input->setPlainText(QStringLiteral("/"));
        input->moveCursor(QTextCursor::End);
        input->setFocus();
    }

    void empty()
    {
        input->clear();
        qDeleteAll(m_chips);
        m_chips.clear();
        m_things.clear();
        shelve();
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(m_dropping ? l.accent : input->hasFocus() ? l.edge : l.line, m_dropping ? 1.6 : 1));
        p.setBrush(l.raised);
        p.drawRoundedRect(QRectF(rect()).adjusted(1, 1, -1, -1), 16, 16);
    }
    void resizeEvent(QResizeEvent *) override
    {
        shelve();
        place();
    }
    void moveEvent(QMoveEvent *) override { place(); }
    void mousePressEvent(QMouseEvent *) override { input->setFocus(); }
    void dragEnterEvent(QDragEnterEvent *e) override
    {
        if (e->mimeData()->hasUrls() || e->mimeData()->hasImage()) {
            m_dropping = true;
            e->acceptProposedAction();
            update();
        }
    }
    void dragLeaveEvent(QDragLeaveEvent *) override
    {
        m_dropping = false;
        update();
    }
    void dropEvent(QDropEvent *e) override
    {
        m_dropping = false;
        update();
        if (take(e->mimeData())) {
            e->acceptProposedAction();
        }
    }

private:
    Picker *m_picker;
    QWidget *m_shelf;
    IconButton *m_go;
    QList<Thing> m_things;
    QList<QWidget *> m_chips;
    QList<Picker::Item> m_commands;
    bool m_busy{false};
    bool m_stops{false};
    bool m_dropping{false};

    bool take(const QMimeData *m)
    {
        bool any = false;
        const auto urls = m->urls();
        for (const QUrl &u : urls) {
            if (u.isLocalFile() && m_things.size() < 20) {
                attach(Thing::file(u.toLocalFile()));
                any = true;
            }
        }
        if (!any && m->hasImage()) {
            const QImage i = qvariant_cast<QImage>(m->imageData());
            if (!i.isNull()) {
                attach(Thing::of(i, QStringLiteral("Pasted picture")));
                any = true;
            }
        }
        return any;
    }

    void shelve()
    {
        const int h = flow(m_chips, 0, 0, qMax(60, width() - 24));
        m_shelf->setFixedHeight(h);
        m_shelf->setVisible(h > 0);
        settle();
    }

    // The round button sends what is written; with nothing written it stops the work.
    void settle()
    {
        const bool some = !input->toPlainText().trimmed().isEmpty() || !m_things.isEmpty();
        m_stops = m_busy && !some;
        m_go->become(m_stops ? Icon::Stop : Icon::Up, m_stops ? QStringLiteral("Stop") : QStringLiteral("Send"));
        m_go->setEnabled(m_stops || some);
        input->fit();
    }

    void submit()
    {
        const QString text = input->toPlainText().trimmed();
        if (!text.isEmpty() || !m_things.isEmpty()) {
            m_picker->hide();
            const QList<Thing> things = m_things; // the box is emptied while it is being sent
            send(text, things);
        }
    }

    void place()
    {
        const QPoint at = mapTo(m_picker->parentWidget(), QPoint(0, 0));
        m_picker->setFixedWidth(width());
        m_picker->move(at.x(), at.y() - m_picker->height() - 6);
    }

    void suggest()
    {
        const QString t = input->toPlainText();
        QList<Picker::Item> fits;
        if (t.startsWith(QLatin1Char('/')) && !t.contains(QLatin1Char(' ')) && !t.contains(QLatin1Char('\n'))) {
            for (const bool start : {true, false}) {
                for (const Picker::Item &c : std::as_const(m_commands)) {
                    if (c.name.startsWith(t, Qt::CaseInsensitive) == start && (start || c.name.contains(t.mid(1), Qt::CaseInsensitive))) {
                        fits << c;
                    }
                }
            }
        }
        m_picker->offer(fits);
        place();
    }
};

// ---------------------------------------------------------------- the sheet

// A row in the sheet: an icon, a name, a word about it, and a mark or a switch at the end.
class SheetRow : public Words
{
public:
    SheetRow(Icon icon, const QString &name, const QString &about, QWidget *parent)
        : Words(name, parent)
        , m_icon(icon)
        , m_about(about)
    {
        setAccessibleDescription(about);
        setCursor(Qt::PointingHandCursor);
        setAttribute(Qt::WA_Hover);
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        setFixedHeight(about.isEmpty() ? high() + 16 : 2 * high() + 10);
    }

    void ticked(bool on)
    {
        m_ticked = on;
        update();
    }
    void tell(const QColor &c) // colour of the word about it, such as a warning
    {
        m_color = c;
        update();
    }
    Toggle *toggle(bool on)
    {
        m_end = new Toggle(this);
        m_end->setChecked(on);
        m_end->setAccessibleName(text());
        return m_end;
    }

protected:
    void resizeEvent(QResizeEvent *) override
    {
        if (m_end) {
            m_end->move(width() - m_end->width() - 8, (height() - m_end->height()) / 2);
        }
    }
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        if (isEnabled() && (underMouse() || hasFocus())) {
            p.setPen(Qt::NoPen);
            p.setBrush(l.hover);
            p.drawRoundedRect(rect(), 8, 8);
        }
        const int left = m_icon == Icon::None ? 10 : 36;
        paintIcon(p, m_icon, QRectF(9, height() / 2.0 - 9, 18, 18), l.soft);
        const int room = width() - left - (m_end ? 50 : 30);
        p.setPen(l.text);
        const QRectF line(left, m_about.isEmpty() ? 0 : 4, room, m_about.isEmpty() ? height() : high());
        p.drawText(line, Qt::AlignVCenter, fontMetrics().elidedText(text(), Qt::ElideRight, room));
        if (!m_about.isEmpty()) {
            p.setPen(m_color.isValid() ? m_color : l.faint);
            QFont small = font();
            small.setPointSizeF(small.pointSizeF() * 0.9);
            p.setFont(small);
            p.drawText(QRectF(left, 4 + high(), room, high()), Qt::AlignVCenter, QFontMetrics(small).elidedText(m_about, Qt::ElideRight, room));
        }
        if (m_ticked) {
            paintIcon(p, Icon::Tick, QRectF(width() - 26, height() / 2.0 - 8, 16, 16), Look::now().accent, 1.9);
        }
    }

private:
    int high() const { return qMax(18, fontMetrics().height() + 1); } // one line of text

    Icon m_icon;
    QString m_about;
    QColor m_color;
    bool m_ticked{false};
    Toggle *m_end{nullptr};
};

class Sheet : public QWidget
{
public:
    explicit Sheet(QWidget *panel)
        : QWidget(panel)
    {
        hide();
        auto *v = new QVBoxLayout(this);
        v->setContentsMargins(6, 6, 6, 6);
        m_scroll = new QScrollArea(this);
        m_scroll->setWidgetResizable(true);
        m_scroll->setFrameShape(QFrame::NoFrame);
        m_scroll->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        m_scroll->setVerticalScrollBar(new Slim(m_scroll));
        m_scroll->viewport()->setAutoFillBackground(false);
        v->addWidget(m_scroll);
    }

    QString what; // which sheet this is, so that its button closes it again

    void clear(const QString &kind)
    {
        what = kind;
        m_page = new QWidget;
        m_page->setAutoFillBackground(false);
        m_column = new QVBoxLayout(m_page);
        m_column->setContentsMargins(0, 0, 0, 0);
        m_column->setSpacing(1);
        m_scroll->setWidget(m_page);
        m_page->setAutoFillBackground(false);
    }

    void heading(const QString &t)
    {
        auto *l = new QLabel(t, m_page);
        l->setTextFormat(Qt::PlainText);
        l->setContentsMargins(10, 7, 10, 4);
        l->setWordWrap(true);
        QPalette p = l->palette();
        p.setColor(QPalette::WindowText, Look::now().faint);
        l->setPalette(p);
        QFont f = l->font();
        f.setPointSizeF(f.pointSizeF() * 0.92);
        l->setFont(f);
        m_column->addWidget(l);
    }

    SheetRow *row(Icon icon, const QString &name, const QString &about, const std::function<void()> &then)
    {
        auto *r = new SheetRow(icon, name, about, m_page);
        QObject::connect(r, &QAbstractButton::clicked, this, [then]() {
            if (then) {
                then();
            }
        });
        m_column->addWidget(r);
        return r;
    }

    // Opens above or below a widget of the panel, as high as it needs to be and there is room for.
    void open(QWidget *anchor, bool below)
    {
        m_anchor = anchor;
        m_below = below;
        fit();
        show();
        raise();
        qApp->installEventFilter(this);
    }

    void fit()
    {
        if (!m_anchor || !m_page) {
            return;
        }
        QWidget *panel = parentWidget();
        const int side = 10;
        const QPoint at = m_anchor->mapTo(panel, QPoint(0, 0));
        const int room = m_below ? panel->height() - at.y() - m_anchor->height() - 14 : at.y() - 14;
        setFixedWidth(panel->width() - 2 * side);
        m_column->activate();
        const int want = m_page->layout()->heightForWidth(width() - 14) > 0 ? m_page->layout()->heightForWidth(width() - 14) : m_page->sizeHint().height();
        setFixedHeight(qBound(60, qMax(want, m_page->minimumSizeHint().height()) + 14, qMax(60, room)));
        move(side, m_below ? at.y() + m_anchor->height() + 6 : at.y() - height() - 6);
    }

    void shut()
    {
        qApp->removeEventFilter(this);
        hide();
    }

    bool eventFilter(QObject *o, QEvent *e) override
    {
        if (e->type() == QEvent::MouseButtonPress && o->isWidgetType()) {
            const QPoint q = static_cast<QMouseEvent *>(e)->globalPosition().toPoint();
            const bool inside = rect().contains(mapFromGlobal(q));
            const bool button = m_anchor && qobject_cast<QAbstractButton *>(o) && parentWidget()->isAncestorOf(static_cast<QWidget *>(o));
            if (!inside && !button) {
                shut();
            }
        } else if ((e->type() == QEvent::ShortcutOverride || e->type() == QEvent::KeyPress) && static_cast<QKeyEvent *>(e)->key() == Qt::Key_Escape) {
            // Kdenlive has a use of its own for this key.
            e->accept();
            if (e->type() == QEvent::KeyPress) {
                shut();
            }
            return true;
        }
        return QWidget::eventFilter(o, e);
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(l.edge, 1));
        p.setBrush(l.raised);
        p.drawRoundedRect(QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5), 12, 12);
    }

private:
    QScrollArea *m_scroll;
    QPointer<QWidget> m_page;
    QVBoxLayout *m_column{nullptr};
    QPointer<QWidget> m_anchor;
    bool m_below{false};
};
