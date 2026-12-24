// SPDX-License-Identifier: GPL-3.0-or-later
//
// Who is working where. The MCP server says so over a pipe of its own, one JSON object per line;
// here it becomes a moving pointer for Claude and one for every helper, outlines round the clips
// they change, and clips that show on the timeline while they are still being made.
//
// All of it is paint on top of Kdenlive: nothing in here changes the project, and the mouse goes
// straight through to what lies underneath.
#pragma once

#include <QAction>
#include <QApplication>
#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLocalServer>
#include <QLocalSocket>
#include <QMainWindow>
#include <QPainter>
#include <QPainterPath>
#include <QPointer>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQmlExpression>
#include <QQuickItem>
#include <QQuickWidget>
#include <QThreadPool>
#include <QTimer>
#include <QWidget>

#include <cmath>
#include <functional>

static QString s(const char *t)
{
    return QString::fromUtf8(t);
}

static bool isA(const QObject *o, const char *className)
{
    for (const QMetaObject *m = o->metaObject(); m; m = m->superClass()) {
        if (qstrcmp(m->className(), className) == 0) {
            return true;
        }
    }
    return false;
}

static QMainWindow *mainWindow()
{
    const auto tops = QApplication::topLevelWidgets();
    for (QWidget *w : tops) {
        if (isA(w, "MainWindow")) {
            return qobject_cast<QMainWindow *>(w);
        }
    }
    return nullptr;
}

// ---------------------------------------------------------------- places in the window

// A place to work at: clips, or a stretch of one track (or of all), or another part of the window.
struct Where
{
    QList<int> clips;
    int track{-1}; // Kdenlive's number for it; -1 is all tracks
    int from{-1};  // frames
    int to{-1};
    QString part; // "monitor", "bin", "chat"
    QPointer<QWidget> widget; // anything else in the window, and where in it
    QPoint spot;

    bool any() const { return !clips.isEmpty() || from >= 0 || !part.isEmpty() || widget; }
    bool onTimeline() const { return part.isEmpty() && !widget && any(); }

    static Where read(const QJsonObject &o)
    {
        Where w;
        const auto clips = o.value(s("clips")).toArray();
        for (const QJsonValue &c : clips) {
            if (c.toInt(-1) >= 0) {
                w.clips << c.toInt();
            }
        }
        w.track = o.value(s("track")).toInt(-1);
        w.from = o.value(s("from")).toInt(-1);
        w.to = qMax(w.from, o.value(s("to")).toInt(-1));
        w.part = o.value(s("part")).toString();
        return w;
    }
};

// Finds those places on the screen. Looks things up again only when they are gone, as this is
// asked many times a second.
class Scene
{
public:
    QQuickWidget *timeline()
    {
        if (m_timeline && m_timeline->isVisible() && m_looked.isValid() && m_looked.elapsed() < 1500) {
            return m_timeline;
        }
        m_looked.start();
        QQuickWidget *found = nullptr;
        const auto tops = QApplication::topLevelWidgets(); // it may have been pulled out into a window of its own
        for (QWidget *top : tops) {
            const auto all = top->findChildren<QQuickWidget *>();
            for (QQuickWidget *q : all) {
                if (!found && q->isVisible() && q->rootObject() && isA(q, "TimelineWidget")) {
                    found = q;
                }
            }
        }
        if (found != m_timeline) {
            m_timeline = found;
            m_view = nullptr;
            m_control = nullptr;
            m_tracks.clear();
            m_clips.clear();
        }
        return m_timeline;
    }

    // Where in the timeline widget the clips are, without the track heads and the ruler.
    QRectF lanes()
    {
        QQuickItem *v = view();
        return v ? v->mapRectToScene(QRectF(0, 0, v->width(), v->height())) : QRectF();
    }

    QRectF rect(const Where &w)
    {
        QRectF r;
        for (int id : w.clips) {
            if (QQuickItem *c = clip(id)) {
                r |= c->mapRectToScene(QRectF(0, 0, c->width(), c->height()));
            }
        }
        const double k = scale();
        if (r.isEmpty() && w.from >= 0 && k > 0) {
            const auto all = tracks();
            for (auto t = all.cbegin(); t != all.cend(); ++t) {
                if (w.track < 0 || t.key() == w.track) {
                    r |= t.value()->mapRectToScene(QRectF(w.from * k, 0, qMax(2.0, (w.to - w.from) * k), t.value()->height()));
                }
            }
        }
        return r;
    }

    // The x of a frame, so a pointer can stand exactly on a cut.
    double x(int frame)
    {
        const auto all = tracks();
        return all.isEmpty() ? -1 : (*all.cbegin())->mapToScene(QPointF(frame * scale(), 0)).x();
    }

    QWidget *part(const QString &name)
    {
        QPointer<QWidget> &w = m_parts[name];
        if (!w && !(m_tried.contains(name) && m_tried[name].elapsed() < 2000)) {
            m_tried[name].start();
            const QByteArray cls = name == s("bin") ? "Bin" : "VideoWidget";
            if (QMainWindow *top = mainWindow()) {
                const auto all = top->findChildren<QWidget *>();
                for (QWidget *c : all) {
                    if (!w && isA(c, cls.constData()) && (name == s("bin") || inside(c, "projectmonitor"))) {
                        w = c;
                    }
                }
            }
        }
        return w && w->isVisible() ? w.data() : nullptr;
    }

    // Bring a place into view; the timeline glides there over the next ticks.
    bool reveal(const Where &w)
    {
        QQuickItem *v = view();
        const QRectF r = rect(w);
        const QRectF l = lanes();
        if (!v || r.isEmpty() || l.isEmpty()) {
            return false;
        }
        const double cx = v->property("contentX").toDouble();
        const double cy = v->property("contentY").toDouble();
        m_goal = QPointF(cx, cy);
        if (r.left() < l.left() || r.left() > l.right() - 60) {
            m_goal.setX(qBound(0.0, cx + r.left() - l.left() - l.width() * 0.3, qMax(0.0, v->property("contentWidth").toDouble() - v->width())));
        }
        if (r.height() < l.height() && r.intersected(l).height() < r.height() * 0.6) {
            m_goal.setY(qBound(0.0, cy + r.center().y() - l.center().y(), qMax(0.0, v->property("contentHeight").toDouble() - v->height())));
        }
        return m_gliding = QLineF(m_goal, QPointF(cx, cy)).length() > 1;
    }

    bool glide()
    {
        QQuickItem *v = m_gliding ? view() : nullptr;
        if (!v) {
            return m_gliding = false;
        }
        const QPointF now(v->property("contentX").toDouble(), v->property("contentY").toDouble());
        QPointF next = now + (m_goal - now) * 0.35;
        if (QLineF(next, m_goal).length() < 2) {
            next = m_goal;
            m_gliding = false;
        }
        if (next.x() != now.x()) {
            v->setProperty("contentX", qRound(next.x()));
        }
        if (next.y() != now.y()) {
            v->setProperty("contentY", qRound(next.y()));
        }
        return m_gliding;
    }

    void stay() { m_gliding = false; }

private:
    QPointer<QQuickWidget> m_timeline;
    QPointer<QQuickItem> m_view;
    QPointer<QObject> m_control;
    QHash<int, QPointer<QQuickItem>> m_tracks;
    struct Found
    {
        QPointer<QQuickItem> item;
        QElapsedTimer tried;
    };
    QHash<int, Found> m_clips;
    QHash<QString, QPointer<QWidget>> m_parts;
    QHash<QString, QElapsedTimer> m_tried;
    QElapsedTimer m_looked;
    QElapsedTimer m_counted;
    QPointF m_goal;
    bool m_gliding{false};

    static bool inside(QObject *o, const char *name)
    {
        for (; o; o = o->parent()) {
            if (o->objectName() == QLatin1String(name)) {
                return true;
            }
        }
        return false;
    }

    QObject *qml(const char *name)
    {
        QQuickWidget *w = timeline();
        if (!w || !w->rootObject()) {
            return nullptr;
        }
        QQmlContext *c = QQmlEngine::contextForObject(w->rootObject());
        QQmlExpression e(c ? c : w->rootContext(), w->rootObject(), s(name));
        return e.evaluate().value<QObject *>();
    }

    QQuickItem *view()
    {
        timeline();
        if (!m_view) {
            m_view = qobject_cast<QQuickItem *>(qml("scrollView"));
        }
        return m_view;
    }

    double scale()
    {
        timeline();
        if (!m_control) {
            m_control = qml("timeline");
        }
        return m_control ? m_control->property("scaleFactor").toDouble() : 0;
    }

    static void collect(QQuickItem *item, const char *property, const std::function<void(QQuickItem *, int)> &take)
    {
        if (item->metaObject()->indexOfProperty(property) >= 0) {
            take(item, item->property(property).toInt());
            return;
        }
        const auto kids = item->childItems();
        for (QQuickItem *k : kids) {
            collect(k, property, take);
        }
    }

    QHash<int, QQuickItem *> tracks()
    {
        QQuickItem *v = view();
        bool stale = m_tracks.isEmpty() || !m_counted.isValid() || m_counted.elapsed() > 1000;
        for (const auto &t : std::as_const(m_tracks)) {
            stale = stale || !t;
        }
        if (stale) {
            m_counted.start();
            m_tracks.clear();
            if (v) {
                collect(v, "trackInternalId", [this](QQuickItem *i, int id) { m_tracks.insert(id, i); });
            }
        }
        QHash<int, QQuickItem *> all;
        for (auto t = m_tracks.cbegin(); t != m_tracks.cend(); ++t) {
            all.insert(t.key(), t.value());
        }
        return all;
    }

    QQuickItem *clip(int id)
    {
        Found &f = m_clips[id];
        if (f.item && f.item->property("clipId").toInt() == id) {
            return f.item;
        }
        f.item = nullptr;
        if (f.tried.isValid() && f.tried.elapsed() < 120) {
            return nullptr;
        }
        f.tried.start();
        const auto all = tracks();
        for (QQuickItem *t : all) {
            const auto kids = t->childItems();
            for (QQuickItem *k : kids) {
                collect(k, "clipId", [&f, id](QQuickItem *i, int its) {
                    if (its == id && !f.item) {
                        f.item = i;
                    }
                });
            }
        }
        return f.item;
    }
};

// ---------------------------------------------------------------- one pointer

class Pointer : public QWidget
{
public:
    enum Mood { Working, Waiting, Done };

    const QString who;
    const QColor color;
    Where where;
    QElapsedTimer heard;
    bool guest{false}; // from a chat outside this window: nobody tells when it is finished

    Pointer(const QString &name, const QColor &c, QWidget *window)
        : QWidget(window)
        , who(name)
        , color(c)
    {
        setAttribute(Qt::WA_TransparentForMouseEvents);
        setAttribute(Qt::WA_NoSystemBackground);
        setFocusPolicy(Qt::NoFocus);
        setObjectName(s("claude_pointer"));
        m_bold = font();
        m_bold.setBold(true);
        m_clock.start();
        heard.start();
    }

    QPointF tip() const { return m_tip; }
    QRectF labelAt(int corner) const { return boxAt(corner).translated(m_goal); }
    int corner() const { return m_corner; }

    void say(const QString &what, double progress = -1)
    {
        heard.start();
        if (what == m_say && progress == m_progress) {
            return;
        }
        m_say = what;
        m_progress = progress;
        measure();
        update();
    }

    void mood(Mood m)
    {
        if (m_mood != m) {
            m_mood = m;
            m_since.start();
            measure();
            update();
        }
    }
    Mood mood() const { return m_mood; }
    bool gone() const { return m_mood == Done && m_since.elapsed() > LINGER + FADE; }

    void startAt(const QPointF &p)
    {
        m_tip = m_start = m_goal = p;
        settle();
        show();
        raise();
    }

    // Set off for a new place; `step` keeps up with it if it moves in the meantime.
    void fly(int longest)
    {
        m_start = m_tip;
        m_flight.start();
        m_length = 0;
        m_longest = longest;
    }

    void click() { m_click.start(); }

    bool lively() const
    {
        return flying() || m_mood == Working || (m_click.isValid() && m_click.elapsed() < CLICK) || (m_mood == Done && m_since.elapsed() > LINGER - 100);
    }

    bool flying() const { return m_flight.isValid(); }

    void step(const QPointF &goal, int corner)
    {
        m_goal = goal;
        QPointF at = goal;
        if (m_flight.isValid()) {
            const QPointF way = goal - m_start;
            const double far = std::hypot(way.x(), way.y());
            if (m_length == 0) {
                m_length = qMin(m_longest, int(170 + far * 0.32));
            }
            const double t = double(m_flight.elapsed()) / m_length;
            if (t >= 1) {
                m_flight.invalidate();
            } else {
                // Quick off, soft landing, on a slight curve as a hand makes it.
                const double e = 1 - std::pow(1 - t, 3);
                const double bow = std::sin(e * M_PI) * qMin(34.0, far * 0.09);
                const QPointF side = far > 1 ? QPointF(way.y(), -way.x()) / far * bow : QPointF();
                at = m_start + way * e + side;
            }
        } else if (m_mood == Working) {
            const double t = m_clock.elapsed() / 1000.0;
            at += QPointF(std::sin(t * 2.3) * 2.2, std::cos(t * 1.7) * 1.6);
        }
        if (corner != m_corner) {
            m_corner = corner;
            measure();
        }
        m_tip = at;
        settle();
        update();
    }

private:
    static constexpr int LINGER = 2200;
    static constexpr int FADE = 500;
    static constexpr int CLICK = 420;
    static constexpr double AIR = 24; // room for the click ring

    QString m_say;
    double m_progress{-1};
    Mood m_mood{Working};
    QPointF m_tip;
    QPointF m_start;
    QPointF m_goal;
    int m_corner{0};
    int m_length{0};
    int m_longest{430};
    QSizeF m_box{80, 24};
    QRectF m_bounds;
    QFont m_bold;
    QElapsedTimer m_flight;
    QElapsedTimer m_click;
    QElapsedTimer m_since;
    QElapsedTimer m_clock;

    void measure()
    {
        const QFontMetricsF b(m_bold);
        const QFontMetricsF n(font());
        const QString what = shown();
        m_box = QSizeF(qMax(b.horizontalAdvance(who) + (m_mood == Working ? 20 : 0), n.horizontalAdvance(what)) + 18, b.height() + (what.isEmpty() ? 0 : n.height()) + 9 + (m_progress >= 0 ? 5 : 0));
        m_bounds = QRectF(-AIR, -AIR, AIR * 2, AIR * 2) | boxAt(m_corner).adjusted(-2, -2, 2, 2);
    }

    QString shown() const
    {
        return m_mood == Done && m_say.isEmpty() ? QString() : QFontMetricsF(font()).elidedText(m_say, Qt::ElideRight, 250);
    }

    QRectF boxAt(int corner) const
    {
        const bool left = corner & 2;
        const bool above = corner & 1;
        return QRectF(QPointF(left ? -m_box.width() - 5 : 15, above ? -m_box.height() - 5 : 17), m_box);
    }

    void settle()
    {
        if (m_bounds.isNull()) {
            measure();
        }
        const QRect r = m_bounds.translated(m_tip).toAlignedRect();
        if (r != geometry()) {
            setGeometry(r);
        }
    }

    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.translate(m_tip - QPointF(pos()));
        if (m_mood == Done && m_since.elapsed() > LINGER) {
            p.setOpacity(qBound(0.0, 1.0 - double(m_since.elapsed() - LINGER) / FADE, 1.0));
        }
        if (m_click.isValid() && m_click.elapsed() < CLICK) {
            const double t = double(m_click.elapsed()) / CLICK;
            QColor ring = color;
            ring.setAlphaF(float(1 - t));
            p.setBrush(Qt::NoBrush);
            p.setPen(QPen(ring, 3 - 2 * t));
            p.drawEllipse(QPointF(0, 0), 4 + t * 17, 4 + t * 17);
        }
        QPainterPath arrow;
        arrow.moveTo(0, 0);
        arrow.lineTo(0, 18.5);
        arrow.lineTo(4.6, 14.6);
        arrow.lineTo(7.7, 21.4);
        arrow.lineTo(10.9, 20);
        arrow.lineTo(7.8, 13.4);
        arrow.lineTo(13.4, 12.9);
        arrow.closeSubpath();
        p.setPen(QPen(QColor(0, 0, 0, 90), 4, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
        p.drawPath(arrow);
        p.setPen(QPen(Qt::white, 1.8, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
        p.setBrush(color);
        p.drawPath(arrow);

        const QRectF box = boxAt(m_corner);
        p.setPen(QPen(color, 1.5));
        p.setBrush(QColor(16, 18, 24, 236));
        p.drawRoundedRect(box, 6, 6);
        const QFontMetricsF b(m_bold);
        const QRectF text = box.adjusted(9, 4, -9, 0);
        p.setFont(m_bold);
        p.setPen(color.lighter(128));
        p.drawText(text, Qt::AlignLeft | Qt::AlignTop, m_mood == Done ? who + s(" ✓") : who);
        if (m_mood == Working) {
            const QRectF turn(text.right() - 9, text.top() + b.height() / 2 - 4, 8, 8);
            p.setPen(QPen(color.lighter(128), 1.7, Qt::SolidLine, Qt::RoundCap));
            p.setBrush(Qt::NoBrush);
            p.drawArc(turn, int(-m_clock.elapsed() * 360 / 900 % 360) * 16, 250 * 16);
        }
        const QString what = shown();
        if (!what.isEmpty()) {
            p.setFont(font());
            p.setPen(QColor(236, 238, 242));
            p.drawText(text.adjusted(0, b.height(), 0, 0), Qt::AlignLeft | Qt::AlignTop, what);
        }
        if (m_progress >= 0) {
            const QRectF track(text.left(), box.bottom() - 7, text.width(), 3);
            p.setPen(Qt::NoPen);
            p.setBrush(QColor(255, 255, 255, 40));
            p.drawRoundedRect(track, 1.5, 1.5);
            p.setBrush(color);
            p.drawRoundedRect(QRectF(track.topLeft(), QSizeF(track.width() * qBound(0.0, m_progress, 1.0), 3)), 1.5, 1.5);
        }
    }
};

// ---------------------------------------------------------------- paint on the timeline itself

class Stage : public QWidget
{
public:
    // A clip that is still being made, or (when planned) a place somebody will work at.
    struct Ghost
    {
        QString key;
        QString who;
        QString name;
        QColor color;
        Where where;
        bool planned{false};
        double progress{-1};
        QPixmap picture;
        QElapsedTimer heard;
        const void *owner{nullptr};
    };

    Stage(QQuickWidget *timeline, Scene &scene)
        : QWidget(timeline)
        , m_scene(scene)
    {
        setAttribute(Qt::WA_TransparentForMouseEvents);
        setAttribute(Qt::WA_NoSystemBackground);
        setFocusPolicy(Qt::NoFocus);
        setObjectName(s("claude_stage"));
        m_clock.start();
        setGeometry(timeline->rect());
        show();
    }

    QList<Ghost> ghosts;

    Ghost *ghost(const QString &key)
    {
        for (Ghost &g : ghosts) {
            if (g.key == key) {
                return &g;
            }
        }
        return nullptr;
    }

    // Something was changed here just now.
    void flash(const Where &w, const QColor &c)
    {
        if (w.onTimeline()) {
            Flash f{w, c, {}};
            f.age.start();
            m_flashes << f;
        }
    }

    bool lively() const
    {
        bool making = false;
        for (const Ghost &g : ghosts) {
            making = making || !g.planned;
        }
        return making || !m_flashes.isEmpty();
    }

    void step()
    {
        for (int i = int(ghosts.size()) - 1; i >= 0; --i) {
            if (ghosts.at(i).heard.elapsed() > (ghosts.at(i).planned ? 600000 : 150000)) {
                ghosts.removeAt(i);
            }
        }
        for (int i = int(m_flashes.size()) - 1; i >= 0; --i) {
            if (m_flashes.at(i).age.elapsed() > GLOW) {
                m_flashes.removeAt(i);
            }
        }
        if (parentWidget() && geometry() != parentWidget()->rect()) {
            setGeometry(parentWidget()->rect());
        }
        const bool used = !ghosts.isEmpty() || !m_flashes.isEmpty();
        if (used || m_used) {
            update();
        }
        m_used = used;
    }

private:
    struct Flash
    {
        Where where;
        QColor color;
        QElapsedTimer age;
    };
    static constexpr int GLOW = 1500;

    Scene &m_scene;
    QList<Flash> m_flashes;
    QElapsedTimer m_clock;
    bool m_used{false};

    static QColor faint(QColor c, int alpha)
    {
        c.setAlpha(alpha);
        return c;
    }

    void paintEvent(QPaintEvent *) override
    {
        const QRectF lanes = m_scene.lanes();
        if (lanes.isEmpty()) {
            return;
        }
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setClipRect(lanes);
        QFont bold = font();
        bold.setBold(true);
        const QFontMetricsF fm(bold);
        int plans = 0;
        for (const Ghost &g : std::as_const(ghosts)) {
            const QRectF r = m_scene.rect(g.where).adjusted(1, 1, -1, -1);
            const QRectF seen = r.intersected(lanes);
            if (seen.width() < 1) {
                continue;
            }
            p.save();
            p.setFont(bold);
            if (g.planned) {
                // Parts can lie over each other, so each has a line of its own for its name.
                p.setPen(QPen(faint(g.color, 170), 1.2, Qt::DashLine));
                p.setBrush(faint(g.color, 16));
                p.drawRoundedRect(r, 4, 4);
                const QString text = fm.elidedText(g.who + s(": ") + g.name, Qt::ElideRight, qMax(60.0, lanes.right() - seen.left() - 20));
                const QRectF tag(seen.left() + 3, r.top() + 3 + plans++ * (fm.height() + 5), fm.horizontalAdvance(text) + 12, fm.height() + 3);
                p.setPen(Qt::NoPen);
                p.setBrush(faint(g.color.darker(230), 235));
                p.drawRoundedRect(tag, 4, 4);
                p.setPen(g.color.lighter(150));
                p.drawText(tag, Qt::AlignCenter, text);
                p.restore();
                continue;
            }
            p.setPen(QPen(g.color, 2));
            p.setBrush(faint(g.color.darker(260), 225));
            p.drawRoundedRect(r, 4, 4);
            QPainterPath shape;
            shape.addRoundedRect(r, 4, 4);
            p.setClipPath(shape, Qt::IntersectClip);
            // Slanted light that keeps moving: this is being worked on.
            p.setPen(Qt::NoPen);
            p.setBrush(faint(g.color, 30));
            const double run = std::fmod(m_clock.elapsed() / 28.0, 32);
            for (double x = r.left() - r.height() - 32 + run; x < seen.right(); x += 32) {
                if (x + r.height() + 14 > seen.left()) {
                    p.drawPolygon(QPolygonF({{x, r.bottom()}, {x + 14, r.bottom()}, {x + 14 + r.height(), r.top()}, {x + r.height(), r.top()}}));
                }
            }
            if (g.progress >= 0) {
                p.setBrush(faint(g.color, 105));
                p.drawRect(QRectF(r.topLeft(), QSizeF(r.width() * qBound(0.0, g.progress, 1.0), r.height())));
            }
            double left = seen.left() + 6;
            if (!g.picture.isNull() && seen.width() > 40) {
                const double h = r.height() - 6;
                const double w = h * g.picture.width() / qMax(1, g.picture.height());
                const QRectF box(qMax(r.left(), lanes.left()) + 3, r.top() + 3, w, h);
                p.setPen(QPen(faint(Qt::white, 70), 1));
                p.setBrush(QColor(12, 13, 18));
                p.drawRect(box);
                p.setRenderHint(QPainter::SmoothPixmapTransform);
                p.drawPixmap(box, g.picture, QRectF(g.picture.rect()));
                left = box.right() + 7;
            }
            QString text = g.name;
            if (g.progress > 0) {
                text += s("  %1%").arg(qRound(qBound(0.0, g.progress, 1.0) * 100));
            }
            const QRectF line(left, r.top(), qMax(0.0, seen.right() - left - 5), qMin(r.height(), fm.height() + 6));
            p.setPen(Qt::white);
            p.drawText(line, Qt::AlignLeft | Qt::AlignVCenter, fm.elidedText(text, Qt::ElideRight, line.width()));
            p.restore();
        }
        for (const Flash &f : std::as_const(m_flashes)) {
            const double t = double(f.age.elapsed()) / GLOW;
            const QRectF r = m_scene.rect(f.where);
            if (r.isEmpty() || t >= 1) {
                continue;
            }
            const double left = t < 0.45 ? 1 : (1 - t) / 0.55;
            if (r.width() <= 3) {
                p.setPen(QPen(faint(f.color, int(255 * left)), 2.2));
                p.drawLine(QPointF(r.left(), r.top()), QPointF(r.left(), r.bottom()));
            } else {
                p.setPen(QPen(faint(f.color, int(255 * left)), 2));
                p.setBrush(faint(f.color, int(70 * left)));
                p.drawRoundedRect(r.adjusted(1, 1, -1, -1), 4, 4);
            }
        }
    }
};

// ---------------------------------------------------------------- everybody

class Crew : public QObject
{
public:
    // Set by the chat panel, which knows which helper made which call.
    std::function<QString(const QString &call)> nameOf;
    std::function<QPoint(const QString &who)> chatSpot; // on the screen
    std::function<void(const QString &call, const QString &who, const QJsonObject &news)> told;
    std::function<void(const QString &key, const QPixmap &picture)> pictured;
    // Set by the hands, which work everywhere but on the timeline.
    std::function<void(QLocalSocket *from, const QString &who, const QJsonObject &ask)> hands;
    std::function<QJsonObject()> beside; // the chat that opened Kdenlive wants its window at the side

    explicit Crew(QMainWindow *window)
        : QObject(window)
        , m_window(window)
    {
        // The bridge runs this between the steps of one edit, while Kdenlive is held still for it:
        // a moment to draw the timeline as it now is and to move the pointers.
        auto *show = new QAction(window);
        show->setObjectName(s("claude_show"));
        QObject::connect(show, &QAction::triggered, this, [this]() { breathe(); });

        m_tick.setTimerType(Qt::PreciseTimer);
        QObject::connect(&m_tick, &QTimer::timeout, this, [this]() { advance(); });
        qApp->installEventFilter(this);

        const QString name = s("kdenlive-claude-panel-%1").arg(QCoreApplication::applicationPid());
        QLocalServer::removeServer(name);
        m_server.setSocketOptions(QLocalServer::UserAccessOption);
        QObject::connect(&m_server, &QLocalServer::newConnection, this, [this]() { accept(); });
        if (!m_server.listen(name)) {
            qWarning("Claude panel: cannot listen: %s", qPrintable(m_server.errorString()));
        }
        QObject::connect(qApp, &QCoreApplication::aboutToQuit, this, [this]() { close(); });
    }

    ~Crew() override { close(); }

    static bool isMain(const QString &who) { return who.isEmpty() || who.compare(s("Claude"), Qt::CaseInsensitive) == 0; }

    // Claude has its own colour; helpers get theirs in the order they turn up.
    QColor colorOf(const QString &who)
    {
        if (isMain(who)) {
            return QColor(0xD9, 0x77, 0x57);
        }
        static const QColor palette[] = {QColor(0x4C, 0xC3, 0x5A), QColor(0xF0, 0xA0, 0x30), QColor(0x9B, 0x6D, 0xF2), QColor(0x2F, 0xB8, 0xC4),
                                         QColor(0xE8, 0x5D, 0x9A), QColor(0x5B, 0x9B, 0xF5), QColor(0xB8, 0xC4, 0x2F), QColor(0xE0, 0x6B, 0x4A)};
        const QString key = who.toLower();
        if (!m_colors.contains(key)) {
            m_colors.insert(key, int(m_colors.size()));
        }
        return palette[m_colors.value(key) % 8];
    }

    // What the panel says itself, from what it sees of the chat.
    void say(const QString &who, const QString &what)
    {
        Pointer *p = pointer(who);
        p->mood(Pointer::Working);
        p->say(what);
        wake();
    }

    // To a button, a field, anything in one of Kdenlive's windows.
    void touch(const QString &who, QWidget *w, const QPoint &at, const QString &what, int longest = 240)
    {
        Where to;
        to.widget = w;
        to.spot = at;
        Pointer *p = pointer(who);
        p->mood(Pointer::Working);
        if (!what.isEmpty()) {
            p->say(what);
        }
        send(p, to, longest);
    }

    // The middle of the part of a clip that can be seen. Brings it into view first if it is not.
    QWidget *clip(int id, QPoint *at)
    {
        Where w;
        w.clips << id;
        const QRectF seen = m_scene.rect(w).intersected(m_scene.lanes());
        if (m_scene.reveal(w)) {
            wake();
        }
        if (m_scene.rect(w).isEmpty()) {
            return nullptr;
        }
        *at = (seen.isEmpty() ? m_scene.lanes() : seen).center().toPoint();
        return m_scene.timeline();
    }

    void press(const QString &who)
    {
        if (Pointer *p = find(who)) {
            p->click();
            wake();
        }
    }

    void rest(const QString &who, const QString &what = QString())
    {
        if (Pointer *p = find(who)) {
            p->say(what);
            p->mood(Pointer::Done);
            wake();
        }
    }

    // The turn is over: nobody is working any more, whatever was planned.
    void finish()
    {
        for (const auto &p : std::as_const(m_pointers)) {
            if (p && !p->guest && p->mood() != Pointer::Done) {
                p->say(QString());
                p->mood(Pointer::Done);
            }
        }
        if (m_stage) {
            m_stage->ghosts.removeIf([](const Stage::Ghost &g) { return g.planned; });
        }
        wake();
    }

    // The server that belongs to this window's own chat is there.
    bool joined() const { return m_mine; }

    // To that server: what Claude is writing at the moment.
    void draft(const QJsonObject &o)
    {
        if (m_mine) {
            m_mine->write(QJsonDocument(o).toJson(QJsonDocument::Compact) + '\n');
        }
    }

    // Something the panel wants to know from it, such as what is on the timeline now. Always
    // answered: with nothing if it takes too long.
    void ask(QJsonObject o, int patience, const std::function<void(const QJsonObject &)> &then)
    {
        const int id = ++m_wants;
        o.insert(s("id"), id);
        m_asked.insert(id, then);
        QTimer::singleShot(m_mine ? patience : 0, this, [this, id]() { answered(id, {}); });
        draft(o);
    }

    bool eventFilter(QObject *o, QEvent *e) override
    {
        // The timeline stays where the user puts it for a moment. Only by the user, not by a helper;
        // writing in the chat or passing by with the mouse does not count.
        const QEvent::Type t = e->type();
        if ((t == QEvent::MouseButtonPress || t == QEvent::MouseMove || t == QEvent::Wheel || t == QEvent::KeyPress) && e->spontaneous() && o == m_scene.timeline()
            && (t != QEvent::MouseMove || static_cast<QMouseEvent *>(e)->buttons() != Qt::NoButton)) {
            m_touched.start();
            m_scene.stay();
        }
        return QObject::eventFilter(o, e);
    }

private:
    QPointer<QMainWindow> m_window;
    Scene m_scene;
    QPointer<Stage> m_stage;
    QList<QPointer<Pointer>> m_pointers; // in the order they came
    QHash<QString, int> m_colors;
    QLocalServer m_server;
    QHash<QLocalSocket *, QByteArray> m_buffers;
    QPointer<QLocalSocket> m_mine;
    QTimer m_tick;
    QElapsedTimer m_touched;
    QElapsedTimer m_moved;
    int m_pace{90};
    int m_wants{0};
    QHash<int, std::function<void(const QJsonObject &)>> m_asked;
    bool m_closed{false};

    void answered(int id, const QJsonObject &answer)
    {
        if (const auto then = m_asked.take(id)) {
            then(answer);
        }
    }

    static QString key(const QString &who) { return isMain(who) ? s("claude") : who.toLower(); }

    void close()
    {
        if (m_closed) {
            return;
        }
        m_closed = true;
        m_tick.stop();
        m_server.close();
        if (qApp) {
            qApp->removeEventFilter(this);
        }
        for (const auto &p : std::as_const(m_pointers)) {
            delete p;
        }
        m_pointers.clear();
        delete m_stage;
    }

    void wake()
    {
        if (!m_closed && !m_tick.isActive()) {
            m_tick.start(33);
        }
    }

    void breathe()
    {
        if (m_closed) {
            return;
        }
        // The news about this step came through another pipe; make sure it has been read.
        const auto sockets = m_buffers.keys();
        for (QLocalSocket *k : sockets) {
            read(k);
        }
        QEventLoop loop;
        QTimer::singleShot(m_pace, &loop, &QEventLoop::quit);
        loop.exec(QEventLoop::ExcludeUserInputEvents);
    }

    // ---- moving

    Pointer *find(const QString &who) const
    {
        for (const auto &p : m_pointers) {
            if (p && key(p->who) == key(who)) {
                return p;
            }
        }
        return nullptr;
    }

    Pointer *pointer(const QString &who)
    {
        Pointer *p = find(who);
        if (!p) {
            p = new Pointer(isMain(who) ? s("Claude") : who, colorOf(who), m_window);
            const QPoint start = chatSpot ? chatSpot(who) : QPoint();
            p->startAt(start.isNull() ? QPointF(m_window->width() - 60, m_window->height() * 0.6) : QPointF(m_window->mapFromGlobal(start)));
            m_pointers << p;
        }
        return p;
    }

    void send(Pointer *p, const Where &where, int longest = 430)
    {
        if (!where.any()) {
            return;
        }
        p->where = where;
        p->fly(longest);
        // Bring it into view, unless the user is busy there or it was just moved for somebody else.
        if (where.onTimeline() && (!m_touched.isValid() || m_touched.elapsed() > 2500) && (!m_moved.isValid() || m_moved.elapsed() > 1500 || m_pointers.size() == 1)) {
            if (m_scene.reveal(where)) {
                m_moved.start();
            }
        }
        wake();
    }

    // Where a pointer should be now, in the window it is in.
    bool spot(Pointer *p, QPointF *goal)
    {
        const Where &w = p->where;
        QWidget *on = nullptr;
        QPointF at;
        if (w.onTimeline()) {
            on = m_scene.timeline();
            if (!on) {
                return false;
            }
            const QRectF lanes = m_scene.lanes();
            const QRectF r = m_scene.rect(w);
            if (r.isEmpty()) {
                return false;
            }
            const QRectF seen = r.intersected(lanes);
            double x = seen.isEmpty() ? r.center().x() : seen.left() + qMin(seen.width() * 0.5, 130.0);
            if (w.from >= 0 && w.to == w.from) {
                x = m_scene.x(w.from);
            }
            at = QPointF(qBound(lanes.left() + 2, x, lanes.right() - 10), qBound(lanes.top() + 4, (seen.isEmpty() ? r : seen).center().y(), lanes.bottom() - 12));
        } else if (w.part == s("chat")) {
            const QPoint c = chatSpot ? chatSpot(p->who) : QPoint();
            if (c.isNull()) {
                return false;
            }
            *goal = p->window()->mapFromGlobal(c);
            return true;
        } else if (w.part.isEmpty()) {
            on = w.widget;
            if (!on || !on->isVisible()) {
                return false;
            }
            at = w.spot;
        } else {
            on = m_scene.part(w.part);
            if (!on) {
                return false;
            }
            at = QPointF(on->width() * 0.52, on->height() * 0.5);
        }
        if (on->window() != p->window()) { // the timeline or monitor is in a window of its own
            p->setParent(on->window());
            p->show();
            p->raise();
        }
        *goal = on->mapTo(on->window(), at.toPoint());
        return true;
    }

    void advance()
    {
        if (!m_window) {
            return;
        }
        bool lively = m_scene.glide();
        QList<QPair<QWidget *, QRectF>> taken; // name tags already placed, so that they do not cover each other
        QList<QPair<QWidget *, QPointF>> tips;
        for (auto it = m_pointers.begin(); it != m_pointers.end();) {
            Pointer *p = *it;
            if (p && p->guest && p->mood() != Pointer::Done && p->heard.elapsed() > (p->mood() == Pointer::Waiting ? 9000 : 120000)) {
                p->say(QString());
                p->mood(Pointer::Done);
            }
            if (!p || p->gone()) {
                delete p;
                it = m_pointers.erase(it);
                continue;
            }
            QPointF goal = p->tip();
            if (p->mood() == Pointer::Done || !spot(p, &goal)) {
                goal = p->flying() ? goal : p->tip();
            }
            for (const auto &t : std::as_const(tips)) {
                if (t.first == p->window() && QLineF(t.second, goal).length() < 16) {
                    goal += QPointF(20, 13);
                }
            }
            tips << qMakePair(p->window(), goal);
            p->step(goal, corner(p, taken));
            taken << qMakePair(p->window(), p->labelAt(p->corner()));
            lively = lively || p->lively();
            ++it;
        }
        if (m_stage) {
            m_stage->step();
            lively = lively || m_stage->lively();
        }
        if (m_pointers.isEmpty() && (!m_stage || m_stage->ghosts.isEmpty()) && !lively) {
            m_tick.stop();
        } else if (m_tick.interval() != (lively ? 33 : 150)) {
            m_tick.setInterval(lively ? 33 : 150);
        }
    }

    // The side of the pointer where its name tag fits, starting with the one it has.
    int corner(const Pointer *p, const QList<QPair<QWidget *, QRectF>> &taken) const
    {
        const QRectF room(QPointF(4, 4), QSizeF(p->window()->size()) - QSizeF(8, 8));
        int best = p->corner();
        int least = 100;
        for (int n = 0; n < 4; ++n) {
            const int c = n == 0 ? p->corner() : (n - 1 >= p->corner() ? n : n - 1);
            const QRectF box = p->labelAt(c);
            int bad = room.contains(box) ? 0 : 10;
            for (const auto &t : taken) {
                bad += t.first == p->window() && t.second.intersects(box) ? 1 : 0;
            }
            if (bad < least) {
                least = bad;
                best = c;
            }
        }
        return best;
    }

    Stage *stage()
    {
        QQuickWidget *t = m_scene.timeline();
        if (!t) {
            return nullptr;
        }
        if (!m_stage || m_stage->parentWidget() != t) {
            const QList<Stage::Ghost> old = m_stage ? m_stage->ghosts : QList<Stage::Ghost>();
            delete m_stage;
            m_stage = new Stage(t, m_scene);
            m_stage->ghosts = old;
        }
        m_stage->raise();
        return m_stage;
    }

    // ---- news from the servers

    void accept()
    {
        while (QLocalSocket *k = m_server.nextPendingConnection()) {
            m_buffers.insert(k, QByteArray());
            QObject::connect(k, &QLocalSocket::readyRead, this, [this, k]() { read(k); });
            QObject::connect(k, &QLocalSocket::disconnected, this, [this, k]() {
                read(k);
                m_buffers.remove(k);
                if (m_stage) {
                    m_stage->ghosts.removeIf([k](const Stage::Ghost &g) { return g.owner == k; });
                }
                k->deleteLater();
            });
            read(k);
        }
    }

    void read(QLocalSocket *k)
    {
        if (!m_buffers.contains(k)) {
            return;
        }
        m_buffers[k] += k->readAll();
        qsizetype nl;
        while (m_buffers.contains(k) && (nl = m_buffers[k].indexOf('\n')) >= 0) {
            const QByteArray line = m_buffers[k].left(nl);
            m_buffers[k].remove(0, nl + 1);
            const QJsonObject o = QJsonDocument::fromJson(line).object();
            if (!o.isEmpty() && !m_closed) {
                hear(k, o);
            }
        }
    }

    void hear(QLocalSocket *from, const QJsonObject &o)
    {
        const QString what = o.value(s("do")).toString();
        const QString call = o.value(s("call")).toString();
        const bool own = from == m_mine;
        QString who = own && nameOf && !call.isEmpty() ? nameOf(call) : QString();
        if (who.isEmpty()) {
            who = o.value(s("who")).toString().simplified().left(28);
        }
        if (what == s("hello")) {
            if (o.value(s("panel")).toBool()) {
                m_mine = from;
            }
            from->write("{\"panel\":1}\n");
            return;
        }
        if (what == s("answer")) {
            answered(o.value(s("id")).toInt(), o);
            return;
        }
        if (what == s("beside")) {
            QJsonObject a = beside ? beside() : QJsonObject();
            a.insert(s("reply"), o.value(s("id")));
            from->write(QJsonDocument(a).toJson(QJsonDocument::Compact) + '\n');
            return;
        }
        if (what == s("hands")) {
            Pointer *p = pointer(who);
            p->guest = !own;
            if (hands) {
                hands(from, who, o);
            }
            return;
        }
        if (o.contains(s("pace"))) {
            m_pace = qBound(20, o.value(s("pace")).toInt(), 400);
        }
        const Where where = Where::read(o.value(s("at")).toObject());
        const QString say = o.value(s("say")).toString();
        if (what == s("point") || what == s("click")) {
            Pointer *p = pointer(who);
            p->guest = !own;
            p->mood(o.value(s("wait")).toBool() ? Pointer::Waiting : Pointer::Working);
            if (!say.isEmpty()) {
                p->say(say, o.value(s("progress")).toDouble(-1));
            }
            if (what == s("point")) {
                send(p, where, o.contains(s("pace")) ? m_pace : 430);
            } else {
                p->click();
                if (Stage *st = stage()) {
                    st->flash(where, p->color);
                    begun(who);
                }
            }
        } else if (what == s("say")) {
            pointer(who)->say(say, o.value(s("progress")).toDouble(-1));
        } else if (what == s("ghost")) {
            ghost(from, who, o, where);
        } else if (what == s("unghost")) {
            if (m_stage) {
                m_stage->ghosts.removeIf([&o](const Stage::Ghost &g) { return g.key == o.value(s("key")).toString(); });
            }
        } else if (what == s("plan")) {
            plan(from, o.value(s("who")).toString().simplified().left(28), o.value(s("what")).toString().simplified(), where);
        } else if (what == s("idle") && find(who)) {
            Pointer *p = pointer(who);
            p->mood(Pointer::Waiting);
            if (!say.isEmpty()) {
                p->say(say);
            }
        }
        if (told) {
            told(call, who, o);
        }
        wake();
    }

    void ghost(QLocalSocket *from, const QString &who, const QJsonObject &o, const Where &where)
    {
        const QString id = o.value(s("key")).toString();
        if (Stage *st = stage()) {
            Stage::Ghost *g = st->ghost(id);
            if (!g) {
                Stage::Ghost fresh;
                fresh.key = id;
                fresh.who = who;
                fresh.color = colorOf(who);
                fresh.owner = from;
                begun(who);
                st->ghosts << fresh;
                g = &st->ghosts.last();
            }
            g->heard.start();
            if (where.any()) {
                g->where = where;
            }
            if (o.contains(s("name"))) {
                g->name = o.value(s("name")).toString();
            }
            if (o.contains(s("progress"))) {
                g->progress = o.value(s("progress")).toDouble(-1);
            }
        }
        const QByteArray image = o.value(s("image")).toString().toLatin1();
        if (!image.isEmpty()) {
            const QPointer<Crew> me(this);
            QThreadPool::globalInstance()->start([me, id, image]() {
                const QImage i = QImage::fromData(QByteArray::fromBase64(image)).scaled(480, 270, Qt::KeepAspectRatio, Qt::SmoothTransformation);
                QMetaObject::invokeMethod(qApp, [me, id, i]() {
                    if (me && !i.isNull()) {
                        me->picture(id, QPixmap::fromImage(i));
                    }
                }, Qt::QueuedConnection);
            });
        }
    }

    // The plan's mark goes once its helper has put something there.
    void begun(const QString &who)
    {
        m_stage->ghosts.removeIf([&who](const Stage::Ghost &g) { return g.planned && key(g.who) == key(who); });
    }

    void picture(const QString &id, const QPixmap &pixmap)
    {
        if (m_stage) {
            if (Stage::Ghost *g = m_stage->ghost(id)) {
                g->picture = pixmap;
            }
        }
        if (pictured) {
            pictured(id, pixmap);
        }
    }

    // Somebody is given a part of the timeline: it is marked with their name, and they go there.
    void plan(QLocalSocket *from, const QString &who, const QString &task, const Where &where)
    {
        Stage *st = stage();
        if (!st || !where.onTimeline()) {
            return;
        }
        st->ghosts.removeIf([&who](const Stage::Ghost &g) { return g.planned && key(g.who) == key(who); });
        Stage::Ghost g;
        g.key = s("plan-") + key(who);
        g.who = who;
        g.name = task;
        g.color = colorOf(who);
        g.where = where;
        g.planned = true;
        g.owner = from;
        g.heard.start();
        st->ghosts << g;
        send(pointer(who), where, 430);
    }
};
