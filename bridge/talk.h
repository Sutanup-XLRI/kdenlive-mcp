// SPDX-License-Identifier: GPL-3.0-or-later
//
// The pieces a conversation is made of: what the user said, what Claude writes, the steps it takes,
// its helpers at work, pictures, and the cards that ask for an answer.

#pragma once

#include "look.h"

#include <QApplication>
#include <QDesktopServices>
#include <QDialog>
#include <QElapsedTimer>
#include <QFontDatabase>
#include <QHBoxLayout>
#include <QLabel>
#include <QMouseEvent>
#include <QPointer>
#include <QScreen>
#include <QScrollBar>
#include <QTextBlock>
#include <QTextBrowser>
#include <QTextFrame>
#include <QTextList>
#include <QTextTable>
#include <QUrl>
#include <QVBoxLayout>

#include <functional>
#include <memory>

static QString elide(QString t, int n)
{
    t = t.simplified();
    return t.size() > n ? t.left(n - 1) + QChar(0x2026) : t;
}

static QString lasted(qint64 ms)
{
    const int s1 = int(ms / 1000);
    return s1 < 60 ? QStringLiteral("%1 s").arg(s1) : QStringLiteral("%1 min %2 s").arg(s1 / 60).arg(s1 % 60);
}

// ---------------------------------------------------------------- Claude's words

// Markdown that is as tall as it needs to be. It can grow while it is being written.
class Prose : public QTextBrowser
{
public:
    explicit Prose(QWidget *parent, const QColor &ink = QColor())
        : QTextBrowser(parent)
        , m_ink(ink)
    {
        setFrameShape(QFrame::NoFrame);
        setOpenLinks(false);
        setVerticalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        setFocusPolicy(Qt::ClickFocus);
        setUndoRedoEnabled(false);
        document()->setDocumentMargin(0);
        viewport()->setAutoFillBackground(false);
        setAutoFillBackground(false);
        m_later.setSingleShot(true);
        m_later.setInterval(45);
        QObject::connect(&m_later, &QTimer::timeout, this, [this]() { render(); });
        QObject::connect(this, &QTextBrowser::anchorClicked, this, [](const QUrl &u) {
            if (u.scheme() == QLatin1String("https") || u.scheme() == QLatin1String("http")) {
                QDesktopServices::openUrl(u);
            }
        });
        setFixedHeight(fontMetrics().height());
    }

    void say(const QString &markdown)
    {
        m_text = markdown;
        render();
    }

    void more(const QString &piece)
    {
        m_text += piece;
        if (!m_later.isActive()) {
            m_later.start();
        }
    }

    QString said() const { return m_text; }

    // Nothing is fetched for a text: no pictures from the web, no files.
    QVariant loadResource(int, const QUrl &) override { return {}; }

protected:
    void resizeEvent(QResizeEvent *e) override
    {
        QTextBrowser::resizeEvent(e);
        fit();
    }

    void wheelEvent(QWheelEvent *e) override { e->ignore(); } // the conversation scrolls, not one answer in it

    void changeEvent(QEvent *e) override
    {
        QTextBrowser::changeEvent(e);
        if ((e->type() == QEvent::PaletteChange || e->type() == QEvent::FontChange) && !m_text.isEmpty() && !m_rendering) {
            m_later.start();
        }
    }

private:
    QString m_text;
    QTimer m_later;
    QColor m_ink;
    bool m_rendering{false};

    void render()
    {
        m_rendering = true;
        QPalette p = palette();
        p.setColor(QPalette::Text, m_ink.isValid() ? m_ink : Look::now().text);
        p.setColor(QPalette::Base, Qt::transparent);
        setPalette(p);
        document()->setDefaultFont(font());
        document()->setMarkdown(m_text, QTextDocument::MarkdownDialectGitHub);
        document()->setIndentWidth(fontMetrics().height() * 1.4); // lists do not need more of a narrow panel
        dress();
        fit();
        m_rendering = false;
    }

    void fit()
    {
        document()->setTextWidth(viewport()->width());
        const int h = qMax(fontMetrics().height(), int(std::ceil(document()->size().height())));
        if (h != height()) {
            setFixedHeight(h);
        }
    }

    // Room between lines and paragraphs, headings that are not shouting, and code that looks like code.
    void dress()
    {
        const Look &l = Look::now();
        const QString fixed = QFontDatabase::systemFont(QFontDatabase::FixedFont).family();
        const auto isCode = [](const QTextBlock &b) {
            return b.isValid() && (b.blockFormat().hasProperty(QTextFormat::BlockCodeFence) || b.blockFormat().hasProperty(QTextFormat::BlockCodeLanguage));
        };
        QList<QPair<QPair<int, int>, QTextCharFormat>> marks;
        QTextCursor c(document());
        c.beginEditBlock();
        for (QTextBlock b = document()->begin(); b.isValid(); b = b.next()) {
            QTextBlockFormat f = b.blockFormat();
            const bool code = isCode(b);
            const int level = f.headingLevel();
            if (code) {
                f.setBackground(l.sunken);
                f.setTopMargin(isCode(b.previous()) ? 0 : 4);
                f.setBottomMargin(isCode(b.next()) ? 0 : 10);
                f.setNonBreakableLines(false);
            } else {
                f.setLineHeight(130, QTextBlockFormat::ProportionalHeight);
                f.setTopMargin(level && b != document()->begin() ? 8 : 0);
                f.setBottomMargin(!b.next().isValid() ? 0 : level ? 4 : b.textList() ? 3 : 9);
            }
            c.setPosition(b.position());
            c.setBlockFormat(f);
            for (auto it = b.begin(); !it.atEnd(); ++it) {
                const QTextFragment t = it.fragment();
                QTextCharFormat m;
                if (level) {
                    m.setFontPointSize(font().pointSizeF() + qMax(0, 4 - level) * 0.8);
                    m.setProperty(QTextFormat::FontSizeAdjustment, 0);
                    m.setFontWeight(QFont::DemiBold);
                }
                if (code || t.charFormat().fontFixedPitch()) {
                    m.setFontFamilies({fixed});
                    m.setFontPointSize(font().pointSizeF() * 0.93);
                    if (!code) {
                        m.setBackground(l.sunken);
                    }
                }
                if (t.charFormat().isAnchor()) {
                    m.setForeground(l.accent);
                    m.setFontUnderline(true);
                }
                if (m.propertyCount()) {
                    marks.append(qMakePair(qMakePair(t.position(), t.position() + t.length()), m));
                }
            }
        }
        for (const auto &m : std::as_const(marks)) {
            c.setPosition(m.first.first);
            c.setPosition(m.first.second, QTextCursor::KeepAnchor);
            c.mergeCharFormat(m.second);
        }
        const auto frames = document()->rootFrame()->childFrames();
        for (QTextFrame *frame : frames) {
            if (auto *t = qobject_cast<QTextTable *>(frame)) {
                QTextTableFormat f = t->format();
                f.setBorderCollapse(true);
                f.setBorder(1);
                f.setBorderBrush(QColor(l.edge.red(), l.edge.green(), l.edge.blue(), 90));
                f.setBorderStyle(QTextFrameFormat::BorderStyle_Solid);
                f.setCellPadding(5);
                f.setCellSpacing(0);
                f.setBottomMargin(8);
                t->setFormat(f);
            }
        }
        c.endEditBlock();
    }
};

// ---------------------------------------------------------------- pictures and files

// A picture in a separate window, as large as fits.
static void enlarge(const QPixmap &picture, QWidget *from)
{
    auto *d = new QDialog(from->window(), Qt::Dialog | Qt::WindowCloseButtonHint);
    d->setAttribute(Qt::WA_DeleteOnClose);
    d->setWindowTitle(QStringLiteral("Picture"));
    auto *v = new QVBoxLayout(d);
    v->setContentsMargins(0, 0, 0, 0);
    auto *l = new QLabel(d);
    const QSize room = from->screen()->availableSize() * 0.8;
    l->setPixmap(picture.width() > room.width() || picture.height() > room.height() ? picture.scaled(room, Qt::KeepAspectRatio, Qt::SmoothTransformation) : picture);
    v->addWidget(l);
    d->show();
}

// Something sent along: a small picture, or the name of a file.
class Chip : public QWidget
{
public:
    std::function<void()> remove; // set where it can still be taken off

    Chip(const QString &name, const QPixmap &picture, QWidget *parent)
        : QWidget(parent)
        , m_name(name)
        , m_picture(picture)
    {
        setToolTip(name);
        setAttribute(Qt::WA_Hover);
        if (m_picture.isNull()) {
            setFixedSize(qMin(190, fontMetrics().horizontalAdvance(name) + 42), 30);
        } else {
            setFixedSize(56, 56);
            setCursor(Qt::PointingHandCursor);
        }
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHints(QPainter::Antialiasing | QPainter::SmoothPixmapTransform);
        const QRectF r = QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5);
        QPainterPath shape;
        shape.addRoundedRect(r, 8, 8);
        if (m_picture.isNull()) {
            p.fillPath(shape, l.hover);
            paintIcon(p, Icon::File, QRectF(7, height() / 2.0 - 8, 16, 16), l.soft);
            p.setPen(l.text);
            const int end = remove ? 24 : 8;
            p.drawText(QRectF(27, 0, width() - 27 - end, height()), Qt::AlignVCenter, fontMetrics().elidedText(m_name, Qt::ElideMiddle, width() - 27 - end));
        } else {
            p.setClipPath(shape);
            const QSizeF full = QSizeF(m_picture.size()).scaled(QSizeF(size()), Qt::KeepAspectRatioByExpanding);
            p.drawPixmap(QRectF(QPointF(width() - full.width(), height() - full.height()) / 2, full), m_picture, QRectF(m_picture.rect()));
            p.setClipping(false);
        }
        p.setPen(QPen(l.line, 1));
        p.setBrush(Qt::NoBrush);
        p.drawPath(shape);
        if (remove && (underMouse() || m_picture.isNull())) {
            const QRectF x = cross();
            p.setPen(Qt::NoPen);
            p.setBrush(m_picture.isNull() ? QColor(Qt::transparent) : QColor(20, 20, 19, 190));
            p.drawEllipse(x);
            paintIcon(p, Icon::Cross, x.adjusted(2, 2, -2, -2), m_picture.isNull() ? l.faint : QColor(Qt::white));
        }
    }

    void mousePressEvent(QMouseEvent *e) override
    {
        if (remove && cross().contains(e->position())) {
            remove();
        } else if (!m_picture.isNull()) {
            enlarge(m_picture, this);
        }
    }

private:
    QString m_name;
    QPixmap m_picture;
    QRectF cross() const { return m_picture.isNull() ? QRectF(width() - 21, height() / 2.0 - 8, 16, 16) : QRectF(width() - 20, 3, 17, 17); }
};

// Places small things from left to right and on to the next line; tells how tall that is.
static int flow(const QList<QWidget *> &things, int left, int top, int width, int gap = 6)
{
    int x = 0;
    int y = 0;
    int row = 0;
    for (QWidget *w : things) {
        if (x && x + w->width() > width) {
            x = 0;
            y += row + gap;
            row = 0;
        }
        w->move(left + x, top + y);
        x += w->width() + gap;
        row = qMax(row, w->height());
    }
    return things.isEmpty() ? 0 : y + row;
}

// ---------------------------------------------------------------- what the user said

class Bubble : public QWidget
{
public:
    Bubble(const QString &text, const QList<QPair<QString, QPixmap>> &things, QWidget *parent)
        : QWidget(parent)
    {
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        for (const auto &t : things) {
            m_things << new Chip(t.first, t.second, this);
        }
        m_text = new QLabel(this);
        m_text->setTextFormat(Qt::PlainText);
        m_text->setWordWrap(true);
        m_text->setTextInteractionFlags(Qt::TextSelectableByMouse);
        m_text->setCursor(Qt::IBeamCursor);
        m_text->setText(text);
        m_text->setVisible(!text.isEmpty());
    }

protected:
    void resizeEvent(QResizeEvent *) override
    {
        const int room = qMax(60, int(width() * 0.9) - 2 * Side);
        const QRect natural = fontMetrics().boundingRect(QRect(0, 0, room, 100000), Qt::TextWordWrap | Qt::TextExpandTabs, m_text->text());
        const int w = m_text->text().isEmpty() ? 0 : qMin(room, natural.width() + 3);
        int things = 0;
        for (const QWidget *t : std::as_const(m_things)) {
            things += t->width() + 6;
        }
        const int inner = qMax(w, qMin(room, qMax(0, things - 6)));
        const int left = width() - inner - 2 * Side;
        const int above = flow(m_things, left + Side, Top, inner);
        const int gap = above && w ? 8 : 0;
        m_text->setFixedWidth(qMax(1, inner));
        const int h = w ? qMax(m_text->heightForWidth(qMax(1, inner)), fontMetrics().height()) : 0;
        m_text->setGeometry(left + Side, Top + above + gap, qMax(1, inner), h);
        m_box = QRect(left, 0, inner + 2 * Side, above + gap + h + 2 * Top);
        if (height() != m_box.height()) {
            setFixedHeight(m_box.height());
        }
        update();
    }

    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(Qt::NoPen);
        p.setBrush(Look::now().bubble);
        p.drawRoundedRect(m_box, 12, 12);
    }

private:
    enum { Side = 13, Top = 9 };
    QLabel *m_text;
    QList<QWidget *> m_things;
    QRect m_box;
};

// ---------------------------------------------------------------- one line about something going on

class Line : public QWidget
{
public:
    enum State { Plain, Busy, Good, Bad };
    std::function<void()> clicked;

    explicit Line(QWidget *parent, Icon icon = Icon::None)
        : QWidget(parent)
        , m_icon(icon)
    {
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        setFixedHeight(fontMetrics().height() + 9);
        setAttribute(Qt::WA_Hover);
        m_tick.setInterval(60);
        QObject::connect(&m_tick, &QTimer::timeout, this, [this]() { update(); });
        m_since.start();
    }

    void set(State state, const QString &text)
    {
        m_state = state;
        m_text = text;
        state == Busy ? m_tick.start() : m_tick.stop();
        update();
    }
    void icon(Icon i)
    {
        m_icon = i;
        update();
    }
    void end(const QString &text) // on the right
    {
        m_end = text;
        update();
    }
    void unfolds(bool can, bool open)
    {
        m_folds = can;
        m_open = open;
        setCursor(can ? Qt::PointingHandCursor : Qt::ArrowCursor);
        update();
    }
    void timed(bool on)
    {
        m_timed = on;
        m_since.start();
    }
    QString text() const { return m_text; }
    State state() const { return m_state; }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        const qreal mid = height() / 2.0;
        const QRectF box(0, mid - 8, 16, 16);
        QColor ink = underMouse() && m_folds ? l.text : l.faint;
        if (m_state == Busy) {
            const qreal t = m_since.elapsed() / 1000.0;
            p.setPen(QPen(l.accent, 1.8, Qt::SolidLine, Qt::RoundCap));
            p.drawArc(box.adjusted(2, 2, -2, -2), int(-t * 360 * 16) % 5760, 110 * 16);
            ink = l.soft;
            ink.setAlphaF(float(0.72 + 0.28 * std::sin(t * 3.4)));
        } else {
            paintIcon(p, m_state == Good ? Icon::Tick : m_state == Bad ? Icon::Cross : m_icon, box, m_state == Good ? l.good : m_state == Bad ? l.bad : ink);
        }
        const QString right = m_timed && m_state == Busy && m_since.elapsed() > 2500 ? lasted(m_since.elapsed()) : m_end;
        const int after = right.isEmpty() ? 0 : fontMetrics().horizontalAdvance(right) + 10;
        const int left = m_icon == Icon::None && m_state == Plain ? 0 : 23;
        const int room = width() - left - after - (m_folds ? 18 : 0);
        const QString shown = fontMetrics().elidedText(m_text, Qt::ElideRight, room);
        p.setPen(ink);
        p.drawText(QRectF(left, 0, room, height()), Qt::AlignVCenter | Qt::AlignLeft, shown);
        if (m_folds) {
            paintIcon(p, m_open ? Icon::Down : Icon::Right, QRectF(left + fontMetrics().horizontalAdvance(shown) + 3, mid - 7, 14, 14), ink);
        }
        if (after) {
            p.setPen(l.faint);
            p.drawText(rect(), Qt::AlignVCenter | Qt::AlignRight, right);
        }
    }
    void mousePressEvent(QMouseEvent *e) override
    {
        if (e->button() == Qt::LeftButton && clicked) {
            clicked();
        }
    }

private:
    Icon m_icon;
    State m_state{Plain};
    QString m_text;
    QString m_end;
    bool m_folds{false};
    bool m_open{false};
    bool m_timed{false};
    QTimer m_tick;
    QElapsedTimer m_since;
};

// ---------------------------------------------------------------- the steps Claude takes

// Steps that follow each other are one line, which opens to show each of them.
class Steps : public QWidget
{
public:
    explicit Steps(QWidget *parent)
        : QWidget(parent)
    {
        auto *v = new QVBoxLayout(this);
        v->setContentsMargins(0, 0, 0, 0);
        v->setSpacing(4);
        m_head = new Line(this);
        m_head->clicked = [this]() {
            if (m_steps.size() > 1 || !m_steps.value(0).said.isEmpty()) {
                m_open = !m_open;
                m_inside->setVisible(m_open);
                title();
            }
        };
        v->addWidget(m_head);
        m_inside = new QWidget(this);
        m_inside->hide();
        auto *i = new QVBoxLayout(m_inside);
        i->setContentsMargins(12, 0, 0, 4);
        i->setSpacing(2);
        v->addWidget(m_inside);
        m_shots = new QWidget(this);
        m_shots->hide();
        v->addWidget(m_shots);
    }

    void add(const QString &id, Icon icon, const QString &what)
    {
        Step n;
        n.id = id;
        n.what = what;
        n.icon = icon;
        n.line = new Line(m_inside, icon);
        n.line->set(Line::Busy, what);
        n.said = QString();
        n.words = new Prose(m_inside, Look::now().faint);
        QFont f = font();
        f.setPointSizeF(f.pointSizeF() * 0.9);
        n.words->setFont(f);
        n.words->hide();
        m_inside->layout()->addWidget(n.line);
        m_inside->layout()->addWidget(n.words);
        m_steps << n;
        title();
    }

    bool has(const QString &id) const { return find(id) >= 0; }

    void rename(const QString &id, Icon icon, const QString &what)
    {
        const int i = find(id);
        if (i >= 0) {
            m_steps[i].what = what;
            m_steps[i].icon = icon;
            m_steps[i].line->icon(icon);
            m_steps[i].line->set(m_steps[i].line->state(), what);
            title();
        }
    }

    // How far a step is, while it is still going on.
    void along(const QString &id, const QString &news)
    {
        const int i = find(id);
        if (i >= 0 && m_steps[i].line->state() == Line::Busy) {
            m_steps[i].line->end(news);
            m_head->end(news);
        }
    }

    void done(const QString &id, bool ok, const QString &said)
    {
        const int i = find(id);
        if (i < 0) {
            return;
        }
        Step &d = m_steps[i];
        d.line->end(QString());
        d.line->set(ok ? Line::Good : Line::Bad, d.what);
        d.said = said.trimmed();
        if (!d.said.isEmpty()) {
            const QStringList lines = d.said.split(QLatin1Char('\n'));
            QString few = lines.mid(0, 14).join(QLatin1Char('\n'));
            if (lines.size() > 14 || few.size() > 1600) {
                few = few.left(1600) + QStringLiteral("\n…");
            }
            d.words->say(QStringLiteral("```\n") + few.replace(QStringLiteral("```"), QStringLiteral("'''")) + QStringLiteral("\n```"));
            d.words->show();
        }
        m_head->end(QString());
        title();
    }

    // Pictures are what the user wants to see, so they are never folded away.
    void show(const QPixmap &picture)
    {
        if (picture.isNull() || m_pictures.size() >= 6) {
            return;
        }
        auto *c = new Chip(QStringLiteral("Picture"), picture, m_shots);
        const QSize size = picture.size().scaled(168, 95, Qt::KeepAspectRatio);
        c->setFixedSize(qMax(40, size.width()), qMax(30, size.height()));
        c->show();
        m_pictures << c;
        m_shots->setVisible(true);
        lay();
    }

    // Whatever was still going on is over.
    void close(bool ok)
    {
        for (Step &d : m_steps) {
            if (d.line->state() == Line::Busy) {
                d.line->set(ok ? Line::Good : Line::Bad, d.what);
            }
        }
        title();
    }

protected:
    void resizeEvent(QResizeEvent *) override { lay(); }

private:
    struct Step
    {
        QString id;
        QString what;
        QString said;
        Icon icon{Icon::None};
        Line *line{nullptr};
        Prose *words{nullptr};
    };
    QList<Step> m_steps;
    Line *m_head;
    QWidget *m_inside;
    QWidget *m_shots;
    QList<QWidget *> m_pictures;
    bool m_open{false};

    int find(const QString &id) const
    {
        for (int i = 0; i < m_steps.size(); ++i) {
            if (m_steps[i].id == id) {
                return i;
            }
        }
        return -1;
    }

    void lay()
    {
        const int h = flow(m_pictures, 0, 2, width());
        m_shots->setFixedHeight(h ? h + 4 : 0);
    }

    void title()
    {
        int busy = -1;
        int bad = 0;
        for (int i = 0; i < m_steps.size(); ++i) {
            busy = m_steps[i].line->state() == Line::Busy ? i : busy;
            bad += m_steps[i].line->state() == Line::Bad;
        }
        const Step &first = m_steps.first();
        QString text = busy >= 0 ? m_steps[busy].what : first.what;
        if (busy < 0 && m_steps.size() > 1) {
            text += m_steps.size() == 2 ? QStringLiteral(" and 1 more step") : QStringLiteral(" and %1 more steps").arg(m_steps.size() - 1);
        }
        m_head->icon(first.icon);
        m_head->set(busy >= 0 ? Line::Busy : bad == m_steps.size() ? Line::Bad : Line::Plain, text);
        m_head->unfolds(m_steps.size() > 1 || !first.said.isEmpty(), m_open);
    }
};

// ---------------------------------------------------------------- the helpers

// Everybody who works on this at the same time: who, on what, and how far.
class Helpers : public QWidget
{
public:
    std::function<void(const QString &task)> stop;

    explicit Helpers(QWidget *parent)
        : QWidget(parent)
    {
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        setMouseTracking(true);
        m_tick.setInterval(70);
        QObject::connect(&m_tick, &QTimer::timeout, this, [this]() { update(); });
        m_since.start();
        m_tick.start();
    }

    void add(const QString &id, const QString &name, const QString &job, const QColor &color)
    {
        One n;
        n.id = id;
        n.name = name;
        n.job = job;
        n.doing = QStringLiteral("starting…");
        n.color = color;
        n.report = new Prose(this, Look::now().soft);
        QFont f = font();
        f.setPointSizeF(f.pointSizeF() * 0.93);
        n.report->setFont(f);
        n.report->hide();
        m_all << n;
        lay();
    }

    bool has(const QString &id) const { return find(id) >= 0; }
    bool working() const
    {
        return std::any_of(m_all.cbegin(), m_all.cend(), [](const One &o) { return o.state == Going; });
    }
    QString nameOf(const QString &id) const
    {
        const int i = find(id);
        return i < 0 ? QString() : m_all[i].name;
    }

    void task(const QString &id, const QString &task)
    {
        const int i = find(id);
        if (i >= 0) {
            m_all[i].task = task;
        }
    }

    void doing(const QString &id, const QString &what, double progress = -1)
    {
        const int i = find(id);
        if (i >= 0 && m_all[i].state == Going) {
            m_all[i].doing = what;
            m_all[i].progress = progress;
            update();
        }
    }

    void stepped(const QString &id, const QString &what)
    {
        const int i = find(id);
        if (i >= 0) {
            m_all[i].steps << what;
            m_all[i].count++;
            if (m_all[i].steps.size() > 6) {
                m_all[i].steps.removeFirst();
            }
            lay();
        }
    }

    void done(const QString &id, bool ok, const QString &report)
    {
        const int i = find(id);
        if (i < 0 || m_all[i].state != Going) {
            return;
        }
        One &o = m_all[i];
        o.state = ok ? Fine : Failed;
        o.doing = report.isEmpty() ? (ok ? o.job : QStringLiteral("stopped")) : elide(report, 160);
        o.took = o.since.elapsed();
        o.report->say(report);
        if (!working()) {
            m_tick.stop();
            m_took = m_since.elapsed();
        }
        lay();
    }

    void close(bool ok)
    {
        for (const One &o : QList<One>(m_all)) {
            done(o.id, ok, QString());
        }
    }

    // Where a helper is in the chat: its pointer sets out from there.
    QPoint spot(const QString &name) const
    {
        for (const One &o : m_all) {
            if (o.name.compare(name, Qt::CaseInsensitive) == 0) {
                return mapToGlobal(QPoint(18, o.top + 18));
            }
        }
        return {};
    }

protected:
    void resizeEvent(QResizeEvent *) override { lay(); }

    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(l.line, 1));
        p.setBrush(l.raised);
        p.drawRoundedRect(QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5), 12, 12);

        const int n = int(m_all.size());
        const int fine = int(std::count_if(m_all.cbegin(), m_all.cend(), [](const One &o) { return o.state == Fine; }));
        const bool on = working();
        const QString word = (on || fine == n ? QString() : QStringLiteral("%1 of ").arg(fine)) + (n == 1 ? QStringLiteral("1 helper") : QStringLiteral("%1 helpers").arg(n));
        p.setPen(l.text);
        QFont bold = font();
        bold.setWeight(QFont::DemiBold);
        p.setFont(bold);
        p.drawText(QRectF(14, 0, width() - 90, head()), Qt::AlignVCenter, on ? QStringLiteral("Running ") + word : word + QStringLiteral(" finished"));
        p.setFont(font());
        p.setPen(l.faint);
        p.drawText(QRectF(0, 0, width() - 14, head()), Qt::AlignVCenter | Qt::AlignRight, lasted(on ? m_since.elapsed() : m_took));

        const qreal t = m_since.elapsed() / 1000.0;
        const int high = line();
        for (const One &o : m_all) {
            const QRectF row(8, o.top, width() - 16, this->row());
            if (m_over == o.id) {
                p.setPen(Qt::NoPen);
                p.setBrush(l.hover);
                p.drawRoundedRect(row.adjusted(0, 1, 0, -1), 8, 8);
            }
            QPainterPath arrow;
            arrow.addPolygon(QPolygonF({{0, 0}, {0, 13}, {3.6, 9.9}, {6.2, 15}, {8.4, 13.9}, {6, 8.9}, {10.6, 8.4}, {0, 0}}));
            p.save();
            p.translate(row.left() + 8, o.top + high / 2.0 + 1);
            p.setPen(QPen(QColor(255, 255, 255, 210), 1));
            p.setBrush(o.color);
            p.drawPath(arrow);
            p.restore();

            const bool halts = m_over == o.id && o.state == Going && !o.task.isEmpty();
            QString right = o.state == Going && o.progress >= 0 ? QStringLiteral("%1%").arg(qRound(o.progress * 100)) : QString();
            const int room = 40;
            p.setFont(bold);
            p.setPen(o.color);
            const int name = QFontMetrics(bold).horizontalAdvance(o.name);
            p.drawText(QRectF(row.left() + 27, o.top + 4, row.width() - 27 - room, high), Qt::AlignVCenter, QFontMetrics(bold).elidedText(o.name, Qt::ElideRight, int(row.width()) - 27 - room));
            p.setFont(font());
            p.setPen(l.faint);
            const int left = int(row.left()) + 27 + name + 8;
            const int space = width() - 8 - room - left;
            if (space > 40) {
                p.drawText(QRectF(left, o.top + 4, space, high), Qt::AlignVCenter, fontMetrics().elidedText(o.job, Qt::ElideRight, space));
            }
            p.setPen(o.state == Going ? l.soft : l.faint);
            p.drawText(QRectF(row.left() + 27, o.top + 4 + high, row.width() - 27 - room, high), Qt::AlignVCenter,
                       fontMetrics().elidedText(o.doing, Qt::ElideRight, int(row.width()) - 27 - room));
            const QRectF corner(row.right() - 28, o.top + 4 + high - 9, 18, 18);
            if (halts) {
                paintIcon(p, Icon::Stop, corner, l.soft);
            } else if (o.state != Going) {
                paintIcon(p, o.state == Fine ? Icon::Tick : Icon::Cross, corner, o.state == Fine ? l.good : l.bad, 1.8);
            } else if (!right.isEmpty()) {
                p.setPen(l.soft);
                p.drawText(QRectF(row.right() - 46, o.top + 4, 38, 2 * high), Qt::AlignVCenter | Qt::AlignRight, right);
            } else {
                p.setPen(QPen(o.color, 1.8, Qt::SolidLine, Qt::RoundCap));
                p.setBrush(Qt::NoBrush);
                p.drawArc(corner.adjusted(2, 2, -2, -2), int(-t * 330 * 16) % 5760, 100 * 16);
            }
            // How far: the true share where it is known, otherwise a sign of life.
            const QRectF track(row.left() + 27, row.bottom() - 7, row.width() - 27 - 12, 3);
            if (o.state == Going) {
                p.setPen(Qt::NoPen);
                p.setBrush(l.line);
                p.drawRoundedRect(track, 1.5, 1.5);
                p.setBrush(o.color);
                if (o.progress >= 0) {
                    p.drawRoundedRect(QRectF(track.left(), track.top(), qMax(3.0, track.width() * qMin(1.0, o.progress)), 3), 1.5, 1.5);
                } else {
                    const qreal w = track.width() * 0.26;
                    const qreal x = (std::sin(t * 1.9 + o.top) + 1) / 2 * (track.width() - w);
                    p.setOpacity(0.75);
                    p.drawRoundedRect(QRectF(track.left() + x, track.top(), w, 3), 1.5, 1.5);
                    p.setOpacity(1);
                }
            }
            if (o.open) {
                p.setPen(l.faint);
                int y = o.top + this->row();
                for (const QString &d : o.steps) {
                    p.drawText(QRectF(row.left() + 27, y, row.width() - 40, high), Qt::AlignVCenter, fontMetrics().elidedText(QStringLiteral("·  ") + d, Qt::ElideRight, int(row.width()) - 40));
                    y += high;
                }
            }
        }
    }

    void mouseMoveEvent(QMouseEvent *e) override
    {
        const int i = at(e->position().toPoint());
        const QString over = i < 0 ? QString() : m_all[i].id;
        if (over != m_over) {
            m_over = over;
            setCursor(i < 0 ? Qt::ArrowCursor : Qt::PointingHandCursor);
            update();
        }
    }
    void leaveEvent(QEvent *) override
    {
        m_over.clear();
        update();
    }
    void mousePressEvent(QMouseEvent *e) override
    {
        const int i = at(e->position().toPoint());
        if (i < 0) {
            return;
        }
        if (m_all[i].state == Going && e->position().x() > width() - 46 && !m_all[i].task.isEmpty() && stop) {
            m_all[i].doing = QStringLiteral("stopping…");
            stop(m_all[i].task);
        } else {
            m_all[i].open = !m_all[i].open;
        }
        lay();
    }

private:
    // As high as the font needs, which differs between computers.
    int line() const { return qMax(17, fontMetrics().height() + 1); }
    int head() const { return line() + 16; }
    int row() const { return 2 * line() + 14; }
    enum State { Going, Fine, Failed };
    struct One
    {
        QString id, task, name, job, doing;
        QStringList steps;
        QColor color;
        double progress{-1};
        State state{Going};
        QElapsedTimer since;
        qint64 took{0};
        int count{0};
        int top{0};
        bool open{false};
        Prose *report{nullptr};
        One() { since.start(); }
    };
    QList<One> m_all;
    QString m_over;
    QTimer m_tick;
    QElapsedTimer m_since;
    qint64 m_took{0};

    int find(const QString &id) const
    {
        for (int i = 0; i < m_all.size(); ++i) {
            if (m_all[i].id == id) {
                return i;
            }
        }
        return -1;
    }

    int at(const QPoint &q) const
    {
        for (int i = 0; i < m_all.size(); ++i) {
            if (q.y() >= m_all[i].top && q.y() < m_all[i].top + row()) {
                return i;
            }
        }
        return -1;
    }

    void lay()
    {
        int y = head();
        for (One &o : m_all) {
            o.top = y;
            y += row();
            const bool words = o.open && !o.report->said().isEmpty();
            if (o.open) {
                y += int(o.steps.size()) * line();
            }
            o.report->setVisible(words);
            if (words) {
                o.report->setFixedWidth(qMax(40, width() - 54));
                o.report->move(35, y + 4);
                y += o.report->height() + 12;
            }
        }
        if (height() != y + 6) {
            setFixedHeight(y + 6);
        }
        update();
    }
};

// ---------------------------------------------------------------- cards

// A card with a thin border: something to know, or something to answer.
class Card : public QWidget
{
public:
    QVBoxLayout *column;

    explicit Card(QWidget *parent, const QColor &edge = QColor())
        : QWidget(parent)
        , m_edge(edge)
    {
        column = new QVBoxLayout(this);
        column->setContentsMargins(14, 12, 14, 12);
        column->setSpacing(8);
    }

    QLabel *words(const QString &text, bool quiet = false)
    {
        auto *l = new QLabel(this);
        l->setTextFormat(Qt::PlainText);
        l->setWordWrap(true);
        l->setTextInteractionFlags(Qt::TextSelectableByMouse);
        l->setText(text);
        l->setMinimumWidth(40);
        if (quiet) {
            QPalette p = l->palette();
            p.setColor(QPalette::WindowText, Look::now().faint);
            l->setPalette(p);
        }
        column->addWidget(l);
        return l;
    }

    QHBoxLayout *row()
    {
        auto *h = new QHBoxLayout;
        h->setSpacing(6);
        column->addLayout(h);
        return h;
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(m_edge.isValid() ? m_edge : l.edge, 1));
        p.setBrush(l.raised);
        p.drawRoundedRect(QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5), 12, 12);
    }

private:
    QColor m_edge;
};

// One choice among several, with a word on what it means.
class Choice : public Words
{
public:
    Choice(const QString &text, const QString &about, QWidget *parent, Icon icon = Icon::None)
        : Words(text, parent)
        , m_icon(icon)
    {
        setCursor(Qt::PointingHandCursor);
        setAttribute(Qt::WA_Hover);
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
        auto *v = new QVBoxLayout(this);
        v->setContentsMargins(icon == Icon::None ? 12 : 36, 8, 30, 8);
        v->setSpacing(1);
        for (const QString &t : {text, about}) {
            if (t.isEmpty()) {
                continue;
            }
            auto *l = new QLabel(t, this);
            l->setTextFormat(Qt::PlainText);
            l->setWordWrap(true);
            l->setAttribute(Qt::WA_TransparentForMouseEvents);
            if (v->count()) {
                QPalette p = l->palette();
                p.setColor(QPalette::WindowText, Look::now().faint);
                l->setPalette(p);
            }
            v->addWidget(l);
        }
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(isChecked() ? l.accent : l.line, 1));
        p.setBrush(underMouse() || isChecked() ? QBrush(l.hover) : QBrush(Qt::NoBrush));
        p.drawRoundedRect(QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5), 9, 9);
        paintIcon(p, m_icon, QRectF(11, height() / 2.0 - 9, 18, 18), l.faint);
        if (isChecked()) {
            paintIcon(p, Icon::Tick, QRectF(width() - 25, height() / 2.0 - 8, 16, 16), l.accent, 1.9);
        }
    }

private:
    Icon m_icon;
};

// A quiet line across the conversation.
class Rule : public QWidget
{
public:
    Rule(const QString &text, QWidget *parent)
        : QWidget(parent)
        , m_text(text)
    {
        setFixedHeight(fontMetrics().height() + 6);
        setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Fixed);
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        const QString t = fontMetrics().elidedText(m_text, Qt::ElideRight, width() - 40);
        const int w = fontMetrics().horizontalAdvance(t) + 20;
        const int y = height() / 2;
        p.setPen(Look::now().line);
        p.drawLine(0, y, (width() - w) / 2, y);
        p.drawLine((width() + w) / 2, y, width(), y);
        p.setPen(Look::now().faint);
        p.drawText(rect(), Qt::AlignCenter, t);
    }

private:
    QString m_text;
};
