package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	eebusapi "github.com/enbility/eebus-go/api"
	ucapi "github.com/enbility/eebus-go/usecases/api"
	evccuc "github.com/enbility/eebus-go/usecases/cem/evcc"
	"github.com/enbility/eebus-go/usecases/cem/evcem"
	spineapi "github.com/enbility/spine-go/api"
	"github.com/enbility/spine-go/model"
	evcceebus "github.com/evcc-io/evcc/server/eebus"
)

const (
	defaultCurrent  = 16.0
	reapplyAttempts = 12
)

type request struct {
	ID     string         `json:"id"`
	Method string         `json:"method"`
	Params map[string]any `json:"params"`
}

type response struct {
	Type   string `json:"type"`
	ID     string `json:"id,omitempty"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

type emitter struct {
	mu sync.Mutex
}

func (e *emitter) send(value any) {
	e.mu.Lock()
	defer e.mu.Unlock()
	_ = json.NewEncoder(os.Stdout).Encode(value)
}

func (e *emitter) event(name string, data any) {
	e.send(map[string]any{
		"type":  "event",
		"event": name,
		"data":  data,
	})
}

func (e *emitter) log(level, message string) {
	e.send(map[string]any{
		"type":    "log",
		"level":   level,
		"message": message,
	})
}

type wallboxController struct {
	mu             sync.RWMutex
	emitter        *emitter
	cem            *evcceebus.CustomerEnergyManagement
	ev             spineapi.EntityRemoteInterface
	connected      bool
	desiredEnabled bool
	maxCurrent     float64
	lastError      string
	reapplying     bool
}

func newWallboxController(
	emit *emitter,
	cem *evcceebus.CustomerEnergyManagement,
	desiredEnabled bool,
	maxCurrent float64,
) *wallboxController {
	if maxCurrent < 6 {
		maxCurrent = defaultCurrent
	}
	return &wallboxController{
		emitter:        emit,
		cem:            cem,
		desiredEnabled: desiredEnabled,
		maxCurrent:     maxCurrent,
	}
}

func (c *wallboxController) Connect(connected bool) {
	c.mu.Lock()
	c.connected = connected
	if !connected {
		c.ev = nil
	}
	c.mu.Unlock()

	c.emitter.event("connection", c.status())
	if connected {
		c.scheduleReapply()
	}
}

func (c *wallboxController) UseCaseEvent(
	_ spineapi.DeviceRemoteInterface,
	entity spineapi.EntityRemoteInterface,
	event eebusapi.EventType,
) {
	c.mu.Lock()
	switch event {
	case evccuc.EvConnected:
		c.ev = entity
	case evccuc.EvDisconnected:
		c.ev = nil
	}
	c.mu.Unlock()

	if event == evccuc.EvConnected {
		c.scheduleReapply()
	}
	if event == evccuc.EvConnected || event == evccuc.EvDisconnected || event == evcem.DataUpdateCurrentPerPhase {
		c.emitter.event("status", c.status())
	}
}

func (c *wallboxController) scheduleReapply() {
	c.mu.Lock()
	if c.reapplying {
		c.mu.Unlock()
		return
	}
	c.reapplying = true
	c.mu.Unlock()

	go func() {
		defer func() {
			c.mu.Lock()
			c.reapplying = false
			c.mu.Unlock()
		}()
		c.reapplyDesiredState()
	}()
}

func (c *wallboxController) snapshot() (spineapi.EntityRemoteInterface, bool, bool, float64) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.ev, c.connected, c.desiredEnabled, c.maxCurrent
}

func (c *wallboxController) setDesired(enabled bool, maxCurrent float64) map[string]any {
	if maxCurrent < 6 {
		maxCurrent = defaultCurrent
	}
	c.mu.Lock()
	c.desiredEnabled = enabled
	c.maxCurrent = maxCurrent
	c.lastError = ""
	ev := c.ev
	c.mu.Unlock()

	if ev == nil || !c.cem.EvCC.EVConnected(ev) {
		return c.status()
	}

	current := 0.0
	if enabled {
		current = maxCurrent
	}
	if err := c.writeCurrentLimits(ev, current); err != nil {
		c.mu.Lock()
		c.lastError = err.Error()
		c.mu.Unlock()
		return c.status()
	}

	c.emitter.event("status", c.status())
	return c.status()
}

func (c *wallboxController) reapplyDesiredState() {
	for attempt := 0; attempt < reapplyAttempts; attempt++ {
		ev, _, enabled, maxCurrent := c.snapshot()
		if ev != nil && c.cem.EvCC.EVConnected(ev) {
			current := 0.0
			if enabled {
				current = maxCurrent
			}
			if err := c.writeCurrentLimits(ev, current); err == nil {
				c.mu.Lock()
				c.lastError = ""
				c.mu.Unlock()
				c.emitter.event("status", c.status())
				return
			} else {
				c.mu.Lock()
				c.lastError = err.Error()
				c.mu.Unlock()
			}
		}
		time.Sleep(time.Duration(attempt+1) * time.Second)
	}
	c.emitter.event("status", c.status())
}

func (c *wallboxController) writeCurrentLimits(ev spineapi.EntityRemoteInterface, current float64) error {
	if current < 1 {
		standard, err := c.cem.EvCC.CommunicationStandard(ev)
		if err != nil || standard == evccuc.EVCCCommunicationStandardUnknown {
			return errors.New("wallbox communication standard is not known yet; charging limit will be retried")
		}
	}

	if !c.cem.OpEV.IsScenarioAvailableAtEntity(ev, evcceebus.OPEVObligationLimit) {
		return errors.New("wallbox has not exposed the OPEV charging-control scenario yet")
	}

	_, maxLimits, _, _ := c.cem.OpEV.CurrentLimits(ev)
	limits := make([]ucapi.LoadLimitsPhase, 0, len(ucapi.PhaseNameMapping))
	for phase := range len(ucapi.PhaseNameMapping) {
		limit := ucapi.LoadLimitsPhase{
			Phase:    ucapi.PhaseNameMapping[phase],
			IsActive: true,
			Value:    current,
		}
		if phase < len(maxLimits) && current >= maxLimits[phase] {
			limit.IsActive = false
		}
		limits = append(limits, limit)
	}

	if err := evcceebus.Await(func(callback func(model.ResultDataType, model.MsgCounterType)) (*model.MsgCounterType, error) {
		return c.cem.OpEV.WriteLoadControlLimits(ev, limits, callback)
	}); err != nil {
		return fmt.Errorf("writing OPEV limits: %w", err)
	}

	if c.cem.OscEV.IsScenarioAvailableAtEntity(ev, evcceebus.OSCEVRecommendationLimit) {
		c.writeSelfConsumptionLimits(ev, current)
	}
	return nil
}

func (c *wallboxController) writeSelfConsumptionLimits(ev spineapi.EntityRemoteInterface, current float64) {
	if _, err := c.cem.OscEV.LoadControlLimits(ev); err != nil {
		return
	}
	minLimits, _, _, err := c.cem.OscEV.CurrentLimits(ev)
	if err != nil {
		return
	}

	limits := make([]ucapi.LoadLimitsPhase, 0, len(ucapi.PhaseNameMapping))
	for phase := range len(ucapi.PhaseNameMapping) {
		limit := ucapi.LoadLimitsPhase{
			Phase:    ucapi.PhaseNameMapping[phase],
			IsActive: false,
			Value:    current,
		}
		if phase < len(minLimits) {
			limit.IsActive = current >= minLimits[phase]
		}
		limits = append(limits, limit)
	}
	_ = evcceebus.Await(func(callback func(model.ResultDataType, model.MsgCounterType)) (*model.MsgCounterType, error) {
		return c.cem.OscEV.WriteLoadControlLimits(ev, limits, callback)
	})
}

func (c *wallboxController) remoteEnabled(ev spineapi.EntityRemoteInterface, fallback bool) bool {
	limits, err := c.cem.OpEV.LoadControlLimits(ev)
	if err != nil {
		return fallback
	}
	for _, limit := range limits {
		if !limit.IsActive || limit.Value >= 1 {
			return true
		}
	}
	return false
}

func (c *wallboxController) status() map[string]any {
	ev, connected, desiredEnabled, _ := c.snapshot()
	result := map[string]any{
		"connected":      connected,
		"enabled":        desiredEnabled,
		"charging_state": "plugged_out",
		"power":          0.0,
		"currents":       []float64{0, 0, 0},
	}

	c.mu.RLock()
	if c.lastError != "" {
		result["error"] = c.lastError
	}
	c.mu.RUnlock()

	if ev == nil || !c.cem.EvCC.EVConnected(ev) {
		return result
	}

	result["enabled"] = c.remoteEnabled(ev, desiredEnabled)
	if chargeState, err := c.cem.EvCC.ChargeState(ev); err == nil {
		switch chargeState {
		case ucapi.EVChargeStateTypeActive:
			result["charging_state"] = "plugged_in_charging"
		case ucapi.EVChargeStateTypeFinished, ucapi.EVChargeStateTypePaused:
			result["charging_state"] = "plugged_in_paused"
		case ucapi.EVChargeStateTypeUnplugged:
			result["charging_state"] = "plugged_out"
		default:
			result["charging_state"] = "plugged_in"
		}
	}

	if currents, err := c.cem.EvCem.CurrentPerPhase(ev); err == nil && len(currents) > 0 {
		for len(currents) < 3 {
			currents = append(currents, 0)
		}
		result["currents"] = currents[:3]
	}

	if powers, err := c.cem.EvCem.PowerPerPhase(ev); err == nil && len(powers) > 0 {
		power := 0.0
		for _, value := range powers {
			power += value
		}
		result["power"] = power
	} else if currents, ok := result["currents"].([]float64); ok {
		power := 0.0
		for _, value := range currents {
			power += value * 230
		}
		result["power"] = power
	}

	if energy, err := c.cem.EvCem.EnergyCharged(ev); err == nil {
		result["energy"] = energy / 1000
	}
	return result
}

type helper struct {
	mu         sync.Mutex
	emitter    *emitter
	instance   *evcceebus.EEBus
	controller *wallboxController
	remoteSKI  string
	remoteIP   string
}

func (h *helper) register(params map[string]any) (map[string]any, error) {
	ski := normalizeSKI(stringParam(params, "ski"))
	if len(ski) != 40 {
		return nil, errors.New("wallbox SKI must contain 40 hexadecimal characters")
	}
	if strings.IndexFunc(ski, func(r rune) bool {
		return !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f'))
	}) >= 0 {
		return nil, errors.New("wallbox SKI contains invalid characters")
	}

	ip := strings.TrimSpace(stringParam(params, "ip"))
	maxCurrent := numberParam(params, "max_current", defaultCurrent)
	desiredEnabled := boolParam(params, "desired_enabled", false)

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.controller != nil {
		h.instance.UnregisterDevice(h.remoteSKI, h.controller)
	}

	controller := newWallboxController(h.emitter, h.instance.CustomerEnergyManagement(), desiredEnabled, maxCurrent)
	if err := h.instance.RegisterDevice(ski, ip, controller); err != nil {
		return nil, err
	}
	h.controller = controller
	h.remoteSKI = ski
	h.remoteIP = ip
	return controller.status(), nil
}

func (h *helper) reconnect() (map[string]any, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.controller == nil || h.remoteSKI == "" {
		return nil, errors.New("wallbox is not configured")
	}
	h.instance.UnregisterDevice(h.remoteSKI, h.controller)
	if err := h.instance.RegisterDevice(h.remoteSKI, h.remoteIP, h.controller); err != nil {
		return nil, err
	}
	return h.controller.status(), nil
}

func (h *helper) unregister() map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.controller != nil {
		h.instance.UnregisterDevice(h.remoteSKI, h.controller)
	}
	h.controller = nil
	h.remoteSKI = ""
	h.remoteIP = ""
	return map[string]any{"unregistered": true}
}

func (h *helper) status() map[string]any {
	h.mu.Lock()
	controller := h.controller
	h.mu.Unlock()
	if controller == nil {
		return map[string]any{
			"connected":      false,
			"enabled":        false,
			"charging_state": "plugged_out",
		}
	}
	return controller.status()
}

func (h *helper) discover() []map[string]any {
	services := h.instance.RemoteServices()
	result := make([]map[string]any, 0, len(services))
	for _, service := range services {
		raw, err := json.Marshal(service)
		if err != nil {
			continue
		}
		var fields map[string]any
		if err := json.Unmarshal(raw, &fields); err != nil {
			continue
		}
		ski := firstString(fields, "ski", "SKI")
		ip := firstString(fields, "ipv4", "IPv4", "ip", "IP")
		shipID := firstString(fields, "shipId", "ShipID", "shipID")
		name := shipID
		if name == "" {
			name = firstString(fields, "name", "Name", "serviceName", "ServiceName")
		}
		result = append(result, map[string]any{
			"ski":  ski,
			"ip":   ip,
			"name": name,
			"raw":  fields,
		})
	}
	return result
}

func loadOrCreateConfig(stateDir string) (*evcceebus.Config, error) {
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return nil, err
	}
	configPath := filepath.Join(stateDir, "eebus-config.json")
	if data, err := os.ReadFile(configPath); err == nil {
		var config evcceebus.Config
		if err := json.Unmarshal(data, &config); err != nil {
			return nil, fmt.Errorf("reading persisted EEBUS config: %w", err)
		}
		config.Secret = ""
		return &config, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	config, err := evcceebus.DefaultConfig(&evcceebus.Config{})
	if err != nil {
		return nil, err
	}
	config.Secret = ""
	data, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(configPath, data, 0o600); err != nil {
		return nil, err
	}
	return config, nil
}

func main() {
	stateDir := flag.String("state-dir", "/userdata/eebus", "persistent EEBUS state directory")
	flag.Parse()

	emit := &emitter{}
	config, err := loadOrCreateConfig(*stateDir)
	if err != nil {
		emit.send(response{Type: "fatal", Error: err.Error()})
		os.Exit(1)
	}
	if _, err := evcceebus.NewServer(*config); err != nil {
		emit.send(response{Type: "fatal", Error: err.Error()})
		os.Exit(1)
	}
	instance, err := evcceebus.Instance()
	if err != nil {
		emit.send(response{Type: "fatal", Error: err.Error()})
		os.Exit(1)
	}

	h := &helper{emitter: emit, instance: instance}
	statusJSON, _ := json.Marshal(evcceebus.GetStatus())
	var identity map[string]any
	_ = json.Unmarshal(statusJSON, &identity)
	emit.send(map[string]any{
		"type":     "ready",
		"identity": identity,
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				emit.event("status", h.status())
			}
		}
	}()

	scanner := bufio.NewScanner(os.Stdin)
	buffer := make([]byte, 0, 64*1024)
	scanner.Buffer(buffer, 1024*1024)
	for scanner.Scan() {
		var req request
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			emit.send(response{Type: "response", Error: "invalid request: " + err.Error()})
			continue
		}

		res := response{Type: "response", ID: req.ID}
		switch req.Method {
		case "discover":
			res.Result = h.discover()
		case "register":
			res.Result, err = h.register(req.Params)
		case "set_charging":
			h.mu.Lock()
			controller := h.controller
			h.mu.Unlock()
			if controller == nil {
				err = errors.New("wallbox is not configured")
			} else {
				res.Result = controller.setDesired(
					boolParam(req.Params, "enabled", false),
					numberParam(req.Params, "max_current", defaultCurrent),
				)
			}
		case "status":
			res.Result = h.status()
		case "reconnect":
			res.Result, err = h.reconnect()
		case "unregister":
			res.Result = h.unregister()
		case "shutdown":
			res.Result = map[string]bool{"stopping": true}
			emit.send(res)
			cancel()
			instance.Shutdown()
			return
		default:
			err = fmt.Errorf("unknown method %q", req.Method)
		}
		if err != nil {
			res.Error = err.Error()
			res.Result = nil
		}
		emit.send(res)
	}

	if err := scanner.Err(); err != nil {
		emit.log("error", "stdin: "+err.Error())
	}
	cancel()
	instance.Shutdown()
}

func normalizeSKI(value string) string {
	return strings.ToLower(strings.NewReplacer(":", "", " ", "", "\t", "", "\n", "").Replace(value))
}

func stringParam(params map[string]any, key string) string {
	if value, ok := params[key].(string); ok {
		return value
	}
	return ""
}

func numberParam(params map[string]any, key string, fallback float64) float64 {
	switch value := params[key].(type) {
	case float64:
		return value
	case int:
		return float64(value)
	default:
		return fallback
	}
}

func boolParam(params map[string]any, key string, fallback bool) bool {
	if value, ok := params[key].(bool); ok {
		return value
	}
	return fallback
}

func firstString(fields map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := fields[key].(string); ok && value != "" {
			return value
		}
	}
	return ""
}
