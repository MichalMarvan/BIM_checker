/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/**
 * IDS Editor Modals
 * Handles modal windows for adding/editing facets
 */

/**
 * Pick a single representative IFC version for property-set lookups.
 * When a spec declares multiple versions (e.g. "IFC4 IFC4X3_ADD2"),
 * we prefer the most feature-rich supported version.
 */
function pickPsetLookupVersion(ifcVersionStr) {
    const tokens = (ifcVersionStr || '').trim().split(/\s+/).filter(Boolean);
    const PRIORITY = ['IFC4X3_ADD2', 'IFC4', 'IFC2X3'];
    for (const v of PRIORITY) {
        if (tokens.includes(v)) {
            return v;
        }
    }
    return tokens[0] || 'IFC4';
}

class IDSEditorModals {
    constructor() {
        this.currentCallback = null;
        this.currentFacetType = null;
        this.currentIfcVersion = 'IFC4'; // Default IFC version
        this.applicabilityFacets = []; // For auto-transfer to requirements
        this._dictionaryCache = null; // Cached dictionary list
        this._fields = {};
        this._value = null;
        this.initializeModals();
    }

    /**
     * Initialize modal structure
     */
    initializeModals() {
        // Create facet modal overlay if it doesn't exist
        let overlay = document.getElementById('facetModalOverlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'facetModalOverlay';
            overlay.className = 'modal-overlay';
            overlay.innerHTML = `
                <div class="modal-container">
                    <div class="modal-header">
                        <h2 id="modalTitle">${t('editor.addFacet')}</h2>
                        <button class="modal-close" onclick="idsEditorModals.closeModal()">&times;</button>
                    </div>
                    <div class="modal-body" id="modalBody">
                        <!-- Dynamic content -->
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" onclick="idsEditorModals.closeModal()">${t('editor.cancel')}</button>
                        <button class="btn btn-primary" onclick="idsEditorModals.saveFacet()">${t('editor.save')}</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);

            // Close on overlay click
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    this.closeModal();
                }
            });
        }

        // Create specification modal overlay
        let specOverlay = document.getElementById('specificationModalOverlay');
        if (!specOverlay) {
            specOverlay = document.createElement('div');
            specOverlay.id = 'specificationModalOverlay';
            specOverlay.className = 'modal-overlay';
            specOverlay.innerHTML = `
                <div class="modal-container">
                    <div class="modal-header">
                        <h2 id="specModalTitle">${t('editor.specification')}</h2>
                        <button class="modal-close" onclick="idsEditorModals.closeSpecificationModal()">&times;</button>
                    </div>
                    <div class="modal-body" id="specModalBody">
                        <!-- Dynamic content -->
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" onclick="idsEditorModals.closeSpecificationModal()">${t('editor.cancel')}</button>
                        <button class="btn btn-primary" onclick="idsEditorModals.saveSpecification()">${t('editor.save')}</button>
                    </div>
                </div>
            `;
            document.body.appendChild(specOverlay);

            // Close on overlay click
            specOverlay.addEventListener('click', (e) => {
                if (e.target === specOverlay) {
                    this.closeSpecificationModal();
                }
            });
        }
    }

    /**
     * Show modal for selecting facet type
     */
    showFacetTypeSelector(callback, ifcVersion = 'IFC4', section = 'applicability') {
        this.currentCallback = callback;
        this.currentIfcVersion = ifcVersion; // Store IFC version for facet modals
        this.currentSection = section; // Store section for cardinality (requirements vs applicability)
        document.getElementById('modalTitle').textContent = t('editor.selectFacetType');
        document.getElementById('modalBody').innerHTML = `
            <div class="facet-type-selector">
                <div class="facet-type-card" onclick="idsEditorModals.selectFacetType('entity')">
                    <div class="facet-type-icon">🏢</div>
                    <div class="facet-type-name">Entity</div>
                </div>
                <div class="facet-type-card" onclick="idsEditorModals.selectFacetType('property')">
                    <div class="facet-type-icon">📋</div>
                    <div class="facet-type-name">Property</div>
                </div>
                <div class="facet-type-card" onclick="idsEditorModals.selectFacetType('attribute')">
                    <div class="facet-type-icon">🏷️</div>
                    <div class="facet-type-name">Attribute</div>
                </div>
                <div class="facet-type-card" onclick="idsEditorModals.selectFacetType('classification')">
                    <div class="facet-type-icon">📚</div>
                    <div class="facet-type-name">Classification</div>
                </div>
                <div class="facet-type-card" onclick="idsEditorModals.selectFacetType('material')">
                    <div class="facet-type-icon">🧱</div>
                    <div class="facet-type-name">Material</div>
                </div>
                <div class="facet-type-card" onclick="idsEditorModals.selectFacetType('partOf')">
                    <div class="facet-type-icon">🔗</div>
                    <div class="facet-type-name">PartOf</div>

                </div>
            </div>
        `;
        this.openModal();
    }

    /**
     * Extract simple value from various formats
     */
    extractSimpleValue(value) {
        if (!value) {
            return '';
        }
        if (typeof value === 'string') {
            return value;
        }
        if (value.type === 'simple' || value.type === 'simpleValue') {
            return value.value || '';
        }
        if (value.value) {
            return value.value;
        }
        return '';
    }

    /**
     * Select facet type and show appropriate form.
     * When adding to requirements, auto-transfers matching applicability data.
     */
    selectFacetType(type) {
        this.currentFacetType = type;

        // Auto-transfer: find matching facet from applicability when in requirements
        let prefill = {};
        if (this.currentSection === 'requirements' && this.applicabilityFacets.length > 0) {
            const match = this.applicabilityFacets.find(f => f.type === type);
            if (match) {
                prefill = JSON.parse(JSON.stringify(match)); // deep clone
            }
        }

        switch (type) {
            case 'entity':
                this.showEntityForm(prefill);
                break;
            case 'property':
                this.showPropertyForm(prefill);
                break;
            case 'attribute':
                this.showAttributeForm(prefill);
                break;
            case 'classification':
                this.showClassificationForm(prefill);
                break;
            case 'material':
                this.showMaterialForm(prefill);
                break;
            case 'partOf':
                this.showPartOfForm(prefill);
                break;
        }
    }

    /**
     * Form text of a facet parameter. The parameter is remembered, so that readField() can
     * return it untouched when the user did not change the text.
     */
    fieldText(id, param) {
        const facets = this.restrictionFacets(param);
        const text = facets
            ? facets.map(facet => facet.value).join(facets[0]?.type === 'pattern' ? '|' : ', ')
            : this.extractSimpleValue(param);
        this._fields[id] = { param, text, facets };
        return text;
    }

    /** Parameter for the current text of a field; null when it is empty. */
    readField(id) {
        const text = document.getElementById(id).value.trim();
        const field = this._fields[id];
        if (field?.param && text === field.text.trim()) {
            return field.param;
        }
        if (!text) {
            return null;
        }
        const type = field?.facets?.[0]?.type;
        if (type === 'pattern') {
            return { type: 'pattern', value: text };
        }
        if (type === 'enumeration') {
            return { type: 'enumeration', values: text.split(',').map(value => value.trim()).filter(Boolean) };
        }
        return { type: 'simpleValue', value: text };
    }

    /** Facets of a restriction in any of the parser and editor shapes, null for a simple value. */
    restrictionFacets(value) {
        if (!value || typeof value === 'string') {
            return null;
        }
        if (value.type === 'simple' || value.type === 'simpleValue') {
            return null;
        }
        return IDSXMLGenerator.prototype.restrictionFacets.call(null, value);
    }

    /**
     * Form that can edit a value: simpleValue, pattern, enumeration, bounds, or `other` for
     * restrictions that are only shown and kept as they are.
     */
    restrictionKind(value) {
        const facets = this.restrictionFacets(value);
        if (!facets) {
            return 'simpleValue';
        }
        const types = facets.map(facet => facet.type);
        const only = pattern => types.length > 0 && types.every(type => pattern.test(type));
        if (only(/^enumeration$/)) {
            return 'enumeration';
        }
        if (only(/^pattern$/) && types.length === 1) {
            return 'pattern';
        }
        const single = prefix => types.filter(type => type.startsWith(prefix)).length <= 1;
        if (only(/^(min|max)(In|Ex)clusive$/) && single('min') && single('max')) {
            return 'bounds';
        }
        return types.length === 0 ? value.type : 'other';
    }

    /** Buttons and fields for a facet value. */
    getValueSection(value, kinds) {
        const kind = this.restrictionKind(value);
        this._value = { original: value || null, kind, current: kind };
        const labels = {
            simpleValue: 'editor.simpleValue', pattern: 'editor.patternRegex', enumeration: 'editor.enumeration',
            bounds: 'editor.bounds', other: 'editor.otherRestriction'
        };
        const shown = kinds.includes(kind) ? kinds : [...kinds, kind];
        const section = `
            <div class="form-group">
                <label>${t('editor.valueRestriction')}</label>
                <div class="restriction-types">
                    ${shown.map(type => `<button type="button" class="restriction-type-btn ${type === kind ? 'active' : ''}" data-type="${type}" onclick="idsEditorModals.selectRestrictionType('${type}')">${t(labels[type])}</button>`).join('')}
                </div>
                <small>${t('editor.anyValueAllowed')}</small>
            </div>

            <div id="restrictionFields">
                ${this.getRestrictionFields(kind, value)}
            </div>
        `;
        return section;
    }

    /** Remembers what an untouched value section reads as; call once the form is in the page. */
    rememberValue() {
        this._value.snapshot = JSON.stringify(this.getRestrictionData(this._value.kind));
    }

    /**
     * Show Entity form
     */
    showEntityForm(data = {}) {
        document.getElementById('modalTitle').textContent = t('editor.entityFacet');

        const datalistOptions = window.IFC_ENTITY_TYPES
            ? window.IFC_ENTITY_TYPES.map(type => `<option value="${type}">`).join('')
            : '';

        document.getElementById('modalBody').innerHTML = `
            <div class="form-group">
                <label>${t('editor.entityNameLabel')}</label>
                <input type="text" id="entityName" list="ifcEntityTypes" value="${this.escapeAttr(this.fieldText('entityName', data.name))}" placeholder="${t('editor.example')} IFCWALL" autocomplete="off">
                <datalist id="ifcEntityTypes">
                    ${datalistOptions}
                </datalist>
                <small>${t('editor.entityTypeDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.predefinedType')}</label>
                <input type="text" id="entityPredefinedType" value="${this.escapeAttr(this.fieldText('entityPredefinedType', data.predefinedType))}" placeholder="${t('editor.example')} SOLIDWALL">
                <small>${t('editor.predefinedTypeDesc')}</small>
            </div>
        `;
    }

    /**
     * Show Property form
     */
    showPropertyForm(data = {}) {
        this._currentBsddPropertyUri = data.uri || null;
        this._bsddPropertyResults = [];

        // Multi-value strings like "IFC4 IFC4X3_ADD2" resolve through pickPsetLookupVersion.
        const propertySets = window.getPropertySetsForVersion(pickPsetLookupVersion(this.currentIfcVersion));

        document.getElementById('modalTitle').textContent = `${t('editor.propertyFacet')} (${this.currentIfcVersion})`;
        document.getElementById('modalBody').innerHTML = `
            ${this.getFacetCardinalityField(data.cardinality || 'required')}

            <div class="form-group">
                <label>${t('bsdd.dictFilter')}:</label>
                <div id="bsddDictFilterPropContainer"></div>
                <input type="hidden" id="bsddDictFilterProp" value="">
                <small>${t('bsdd.filterDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.propertySetNameLabel')}</label>
                <div id="propertySetContainer"></div>
                <small>${t('editor.propertySetName')} (${propertySets.length} ${t('editor.availableFor')} ${this.currentIfcVersion})</small>
            </div>

            <div class="form-group">
                <label>${t('editor.propertyNameLabel')}</label>
                <div id="propertyBaseNameContainer"></div>
                <small>${t('editor.propertyName')}</small>
            </div>

            <div class="bsdd-uri-display" id="bsddPropertyUriDisplay" style="${this._currentBsddPropertyUri ? '' : 'display:none;'}">
                ${t('bsdd.uri')}: <span>${this.escapeHtml(this._currentBsddPropertyUri || '')}</span>
            </div>

            <div class="form-group">
                <label>${t('editor.dataType')}</label>
                <select id="propertyDataType">${this.getDataTypeOptions(data.dataType || '')}</select>
            </div>

            ${this.getValueSection(data.value, ['simpleValue', 'pattern', 'enumeration', 'bounds'])}
        `;
        this.rememberValue();

        new BsddAutocomplete({
            container: document.getElementById('propertySetContainer'),
            inputId: 'propertySet',
            placeholder: `${t('editor.example')} Pset_WallCommon`,
            initialValue: this.fieldText('propertySet', data.propertySet),
            dictionaryFilterId: 'bsddDictFilterProp',
            onSearch: (query, dictUri) => this.searchPropertySets(query, dictUri, propertySets)
        });

        new BsddAutocomplete({
            container: document.getElementById('propertyBaseNameContainer'),
            inputId: 'propertyBaseName',
            placeholder: `${t('editor.example')} FireRating`,
            initialValue: this.fieldText('propertyBaseName', data.baseName),
            dictionaryFilterId: 'bsddDictFilterProp',
            onSearch: (query, dictUri) => this.searchProperties(query, dictUri),
            onSelect: (item) => this.applyBsddProperty(item)
        });

        // Property facets usually target IFC property sets, so the matching IFC dictionary is the default.
        this._initDictionaryFilter(
            'bsddDictFilterPropContainer',
            'bsddDictFilterProp',
            (dicts) => this._findIfcDictionary(dicts)
        );

        this.openModal();
    }

    /** Data types of the current IFC versions, the common ones first; an unknown current one stays selectable. */
    getDataTypeOptions(current) {
        const common = ['IFCLABEL', 'IFCTEXT', 'IFCIDENTIFIER', 'IFCBOOLEAN', 'IFCINTEGER', 'IFCREAL'];
        const versions = String(this.currentIfcVersion || 'IFC4').trim().split(/\s+/);
        const others = window.getDataTypesForVersions(versions).filter(type => !common.includes(type));
        const known = common.includes(current) || others.includes(current);
        const option = type => `<option value="${this.escapeAttr(type)}" ${type === current ? 'selected' : ''}>${this.escapeHtml(type)}</option>`;
        return `
            <option value="">${t('editor.notSpecified')}</option>
            ${current && !known ? option(current) : ''}
            ${common.map(option).join('')}
            <optgroup label="${this.escapeAttr(t('editor.otherDataTypes'))}">${others.map(option).join('')}</optgroup>
        `;
    }

    /**
     * Property sets for a query: official names first, then bSDD classes, which open the list
     * of their property sets (a class name is not a property set name).
     */
    async searchPropertySets(query, dictionaryUri, officialNames) {
        const lowerQuery = query.toLowerCase();
        const official = officialNames
            .filter(name => name.toLowerCase().includes(lowerQuery))
            .slice(0, 20)
            .map(name => ({ name, code: '', dictionaryName: 'IFC' }));
        const search = BsddApi.debouncedSearch(query, dictionaryUri);
        const classes = await (official.length
            ? search.catch(error => {
                if (error.name === 'SupersededError') {
                    throw error;
                }
                return [];
            })
            : search);
        return official.concat(classes.map(item => ({ ...item, expand: () => this.loadClassPropertySets(item) })));
    }

    async loadClassPropertySets(item) {
        this._bsddPropertyResults = await BsddApi.getClassProperties(item.uri);
        const names = [...new Set(this._bsddPropertyResults.map(property => property.propertySet).filter(Boolean))];
        return names.map(name => ({ name, code: '', dictionaryName: item.name }));
    }

    /** Properties of the picked class first, then the whole bSDD. */
    searchProperties(query, dictionaryUri) {
        const lowerQuery = query.toLowerCase();
        const local = this._bsddPropertyResults
            .filter(property => [property.name, property.code].some(text => text.toLowerCase().includes(lowerQuery)))
            .map(property => ({ ...property, value: property.code, dictionaryName: property.propertySet }));
        return local.length
            ? Promise.resolve(local)
            : BsddApi.debouncedSearch(query, dictionaryUri, BsddApi.searchProperties);
    }

    /** Takes over everything bSDD knows about the picked property. */
    applyBsddProperty(item) {
        this._currentBsddPropertyUri = item.uri || null;
        if (item.propertySet) {
            document.getElementById('propertySet').value = item.propertySet;
        }
        const byBsddType = { Boolean: 'IFCBOOLEAN', Integer: 'IFCINTEGER', Real: 'IFCREAL', String: 'IFCLABEL', Text: 'IFCTEXT' };
        const dataType = item.ifcDataType || byBsddType[item.dataType];
        if (dataType) {
            document.getElementById('propertyDataType').innerHTML = this.getDataTypeOptions(dataType);
        }
        this.showBsddUri('bsddPropertyUriDisplay', item.uri);
    }

    showBsddUri(elementId, uri) {
        const display = document.getElementById(elementId);
        display.style.display = uri ? '' : 'none';
        display.querySelector('span').textContent = uri || '';
    }

    /** Writes a value picked in bSDD into the value section. */
    setSimpleValue(value) {
        this.selectRestrictionType('simpleValue');
        document.getElementById('restrictionValue').value = value;
    }

    /**
     * Show Attribute form
     */
    showAttributeForm(data = {}) {
        document.getElementById('modalTitle').textContent = t('editor.attributeFacet');
        document.getElementById('modalBody').innerHTML = `
            ${this.getFacetCardinalityField(data.cardinality || 'required')}

            <div class="form-group">
                <label>${t('editor.attributeNameLabel')}</label>
                <input type="text" id="attributeName" value="${this.escapeAttr(this.fieldText('attributeName', data.name))}" placeholder="${t('editor.example')} Name, GlobalId, Description">
                <small>${t('editor.attributeName')}</small>
            </div>

            ${this.getValueSection(data.value, ['simpleValue', 'pattern', 'enumeration', 'bounds'])}
        `;
        this.rememberValue();
    }

    /**
     * Show Classification form
     */
    showClassificationForm(data = {}) {
        this._currentBsddUri = data.uri || null;

        document.getElementById('modalTitle').textContent = t('editor.classificationFacet');
        document.getElementById('modalBody').innerHTML = `
            ${this.getFacetCardinalityField(data.cardinality || 'required')}

            <div class="form-group">
                <label>${t('bsdd.dictFilter')}:</label>
                <div id="bsddDictFilterContainer"></div>
                <input type="hidden" id="bsddDictFilter" value="">
                <small>${t('bsdd.filterDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('bsdd.searchClass')}</label>
                <div id="bsddClassContainer"></div>
                <small>${t('bsdd.searchClassDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.classSystemLabel')}</label>
                <input type="text" id="classificationSystem" value="${this.escapeAttr(this.fieldText('classificationSystem', data.system))}" placeholder="${this.escapeAttr(t('editor.example'))} Uniclass, OmniClass">
                <small>${t('editor.classSystem')}</small>
            </div>

            <div class="bsdd-uri-display" id="bsddUriDisplay" style="${this._currentBsddUri ? '' : 'display:none;'}">
                ${t('bsdd.uri')}: <span>${this.escapeHtml(this._currentBsddUri || '')}</span>
            </div>

            ${this.getValueSection(data.value, ['simpleValue', 'pattern', 'enumeration'])}
        `;
        this.rememberValue();

        new BsddAutocomplete({
            container: document.getElementById('bsddClassContainer'),
            inputId: 'bsddClass',
            placeholder: `${t('editor.example')} Wall`,
            initialValue: '',
            dictionaryFilterId: 'bsddDictFilter',
            onSearch: (query, dictUri) => BsddApi.debouncedSearch(query, dictUri),
            onSelect: (item) => this.applyBsddClass(item)
        });

        this._initDictionaryFilter('bsddDictFilterContainer', 'bsddDictFilter');
    }

    /** A bSDD class classifies by its code; the classification system is its dictionary. */
    async applyBsddClass(item) {
        this._currentBsddUri = item.uri || null;
        this.setSimpleValue(item.code || item.name);
        this.showBsddUri('bsddUriDisplay', item.uri);
        const systemInput = document.getElementById('classificationSystem');
        systemInput.value = item.dictionaryName || '';
        const dictionaries = await BsddApi.getDictionaries().catch(() => []);
        const dictionary = dictionaries.find(entry => entry.uri === item.dictionaryUri);
        if (dictionary) {
            systemInput.value = dictionary.name;
        }
    }

    /**
     * Show Material form
     */
    showMaterialForm(data = {}) {
        this._currentBsddMaterialUri = data.uri || null;

        document.getElementById('modalTitle').textContent = t('editor.materialFacet');
        document.getElementById('modalBody').innerHTML = `
            ${this.getFacetCardinalityField(data.cardinality || 'required')}

            <div class="form-group">
                <label>${t('bsdd.dictFilter')}:</label>
                <div id="bsddDictFilterMatContainer"></div>
                <input type="hidden" id="bsddDictFilterMat" value="">
                <small>${t('bsdd.filterDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('bsdd.searchMaterial')}</label>
                <div id="bsddMaterialContainer"></div>
                <small>${t('bsdd.searchMaterialDesc')}</small>
            </div>

            <div class="bsdd-uri-display" id="bsddMaterialUriDisplay" style="${this._currentBsddMaterialUri ? '' : 'display:none;'}">
                ${t('bsdd.uri')}: <span>${this.escapeHtml(this._currentBsddMaterialUri || '')}</span>
            </div>

            ${this.getValueSection(data.value, ['simpleValue', 'pattern', 'enumeration'])}
        `;
        this.rememberValue();

        new BsddAutocomplete({
            container: document.getElementById('bsddMaterialContainer'),
            inputId: 'bsddMaterial',
            placeholder: `${t('editor.example')} Concrete, Steel`,
            initialValue: '',
            dictionaryFilterId: 'bsddDictFilterMat',
            onSearch: (query, dictUri) => BsddApi.debouncedSearch(query, dictUri),
            onSelect: (item) => {
                this._currentBsddMaterialUri = item.uri || null;
                this.setSimpleValue(item.name);
                this.showBsddUri('bsddMaterialUriDisplay', item.uri);
            }
        });

        this._initDictionaryFilter('bsddDictFilterMatContainer', 'bsddDictFilterMat');
    }

    /**
     * Show PartOf form
     */
    showPartOfForm(data = {}) {
        const entity = data.entity && typeof data.entity === 'object' ? data.entity : { name: data.entity };
        const relations = [
            'IFCRELAGGREGATES', 'IFCRELASSIGNSTOGROUP', 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELNESTS',
            'IFCRELVOIDSELEMENT IFCRELFILLSELEMENT'
        ];
        document.getElementById('modalTitle').textContent = t('editor.partOfFacet');
        document.getElementById('modalBody').innerHTML = `
            ${this.getFacetCardinalityField(data.cardinality || 'required', false)}

            <div class="form-group">
                <label>${t('editor.parentEntityLabel')}</label>
                <input type="text" id="partOfEntity" value="${this.escapeAttr(this.fieldText('partOfEntity', entity.name))}" placeholder="${this.escapeAttr(t('editor.example'))} IFCBUILDING">
                <small>${t('editor.parentEntity')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.predefinedType')}</label>
                <input type="text" id="partOfPredefinedType" value="${this.escapeAttr(this.fieldText('partOfPredefinedType', entity.predefinedType))}" placeholder="${this.escapeAttr(t('editor.example'))} ELEMENT">
                <small>${t('editor.predefinedTypeDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.relationTypeLabel')}</label>
                <select id="partOfRelation">
                    <option value="">${t('editor.allRelations')}</option>
                    ${relations.map(name => `<option value="${name}" ${data.relation === name ? 'selected' : ''}>${name}</option>`).join('')}
                </select>
                <small>${t('editor.relationTypeDesc')}</small>
            </div>
        `;
    }

    /**
     * Get restriction fields HTML for a kind of value (see restrictionKind)
     */
    getRestrictionFields(kind, value) {
        const facets = this.restrictionFacets(value) || [];

        switch (kind) {
            case 'simpleValue':
                return `
                    <div class="form-group">
                        <label>${t('editor.valueLabel')}</label>
                        <input type="text" id="restrictionValue" value="${this.escapeAttr(this.extractSimpleValue(value))}" placeholder="${this.escapeAttr(t('editor.enterValue'))}">
                    </div>
                `;

            case 'pattern':
                return `
                    <div class="form-group">
                        <label>${t('editor.regexPatternLabel')}</label>
                        <input type="text" id="restrictionPattern" value="${this.escapeAttr(facets[0]?.value ?? '')}" placeholder="${this.escapeAttr(t('editor.example'))} WALL.*">
                        <small>${t('editor.regexPattern')}</small>
                    </div>
                `;

            case 'enumeration': {
                const values = facets.length ? facets.map(facet => facet.value) : [''];
                return `
                    <div class="form-group">
                        <label>${t('editor.enumerationValues')}</label>
                        <div class="enumeration-list" id="enumerationList">
                            ${values.map(item => this.getEnumItem(item)).join('')}
                        </div>
                        <button type="button" class="add-enum-btn" onclick="idsEditorModals.addEnumValue()">${t('editor.addValue')}</button>
                    </div>
                `;
            }

            case 'bounds':
                return `
                    <div class="bounds-inputs">
                        ${this.getBoundField('Min', facets.find(facet => facet.type.startsWith('min')))}
                        ${this.getBoundField('Max', facets.find(facet => facet.type.startsWith('max')))}
                    </div>
                `;

            default:
                return `
                    <div class="form-group">
                        <ul>${facets.map(facet => `<li><code>${this.escapeHtml(facet.type)}: ${this.escapeHtml(facet.value)}</code></li>`).join('')}</ul>
                        <small>${t('editor.otherRestrictionDesc')}</small>
                    </div>
                `;
        }
    }

    getEnumItem(value = '') {
        return `
            <div class="enumeration-item">
                <input type="text" value="${this.escapeAttr(value)}" placeholder="${this.escapeAttr(t('editor.enterValue'))}" class="enum-value">
                <button type="button" onclick="idsEditorModals.removeEnumValue(this)">✕</button>
            </div>
        `;
    }

    getBoundField(side, facet) {
        const exclusive = Boolean(facet?.type.endsWith('Exclusive'));
        const label = this.escapeAttr(t(side === 'Min' ? 'editor.minValue' : 'editor.maxValue'));
        return `
            <div class="form-group">
                <label for="bounds${side}">${label}</label>
                <input type="number" id="bounds${side}" value="${this.escapeAttr(facet?.value ?? '')}" step="any">
                <select id="bounds${side}Type" aria-label="${label}">
                    <option value="Inclusive">${t('editor.inclusive')}</option>
                    <option value="Exclusive" ${exclusive ? 'selected' : ''}>${t('editor.exclusive')}</option>
                </select>
            </div>
        `;
    }

    /**
     * Select restriction type
     */
    selectRestrictionType(type) {
        document.querySelectorAll('.restriction-type-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.type === type);
        });
        this._value.current = type;
        document.getElementById('restrictionFields').innerHTML =
            this.getRestrictionFields(type, type === this._value.kind ? this._value.original : null);
    }

    /**
     * Add enumeration value
     */
    addEnumValue() {
        document.getElementById('enumerationList').insertAdjacentHTML('beforeend', this.getEnumItem());
    }

    /**
     * Remove enumeration value
     */
    removeEnumValue(button) {
        button.parentElement.remove();
    }

    /**
     * Save facet data
     */
    saveFacet() {
        const readers = {
            entity: 'getEntityData',
            property: 'getPropertyData',
            attribute: 'getAttributeData',
            classification: 'getClassificationData',
            material: 'getMaterialData',
            partOf: 'getPartOfData'
        };

        try {
            const facetData = this[readers[this.currentFacetType]]();

            if (this.currentCallback) {
                this.currentCallback(facetData);
            }

            this.closeModal();
        } catch (error) {
            alert(t('editor.saveError') + ' ' + error.message);
        }
    }

    /** Adds the parts every facet shares: value, bSDD URI and cardinality, each only when set. */
    completeFacet(facet, { value = null, uri = null } = {}) {
        if (value) {
            facet.value = value;
        }
        if (uri) {
            facet.uri = uri;
        }
        const cardinality = this.getCurrentFacetCardinality();
        if (cardinality) {
            facet.cardinality = cardinality;
        }
        return facet;
    }

    /**
     * Get entity data from form
     */
    getEntityData() {
        const name = this.readField('entityName');
        if (!name) {
            throw new Error(t('editor.entityNameRequired'));
        }

        const facet = { type: 'entity', name };
        const predefinedType = this.readField('entityPredefinedType');
        if (predefinedType) {
            facet.predefinedType = predefinedType;
        }
        return facet;
    }

    /**
     * Get property data from form
     */
    getPropertyData() {
        const propertySet = this.readField('propertySet');
        const baseName = this.readField('propertyBaseName');
        if (!propertySet || !baseName) {
            throw new Error(t('editor.psetBaseNameRequired'));
        }

        const dataType = document.getElementById('propertyDataType').value;
        const facet = { type: 'property', propertySet, baseName };
        if (dataType) {
            facet.dataType = dataType;
        }
        return this.completeFacet(facet, {
            value: this.getValue(window.getRestrictionBase(dataType)),
            uri: this._currentBsddPropertyUri
        });
    }

    /**
     * Get attribute data from form
     */
    getAttributeData() {
        const name = this.readField('attributeName');
        if (!name) {
            throw new Error(t('editor.attributeNameRequired'));
        }
        return this.completeFacet({ type: 'attribute', name }, { value: this.getValue() });
    }

    /**
     * Get classification data from form
     */
    getClassificationData() {
        const system = this.readField('classificationSystem');
        if (!system) {
            throw new Error(t('editor.classSystemRequired'));
        }
        return this.completeFacet({ type: 'classification', system }, { value: this.getValue(), uri: this._currentBsddUri });
    }

    /**
     * Get material data from form
     */
    getMaterialData() {
        return this.completeFacet({ type: 'material' }, { value: this.getValue(), uri: this._currentBsddMaterialUri });
    }

    /**
     * Get partOf data from form
     */
    getPartOfData() {
        const name = this.readField('partOfEntity');
        if (!name) {
            throw new Error(t('editor.parentEntityRequired'));
        }

        const facet = { type: 'partOf', entity: { type: 'entity', name } };
        const predefinedType = this.readField('partOfPredefinedType');
        if (predefinedType) {
            facet.entity.predefinedType = predefinedType;
        }
        const relation = document.getElementById('partOfRelation').value;
        if (relation) {
            facet.relation = relation;
        }
        return this.completeFacet(facet);
    }

    /**
     * Get current facet cardinality from form (if in requirements section)
     */
    getCurrentFacetCardinality() {
        const cardinalitySelect = document.getElementById('facetCardinality');
        if (cardinalitySelect) {
            return cardinalitySelect.value;
        }
        return null; // No cardinality (applicability section or entity facet)
    }

    /**
     * Value of the form; null means "any value". An untouched value is returned as it came.
     * @param {string} [requiredBase] - xs:base the data type prescribes for restrictions
     */
    getValue(requiredBase = '') {
        const { original, kind, current, snapshot } = this._value;
        const data = this.getRestrictionData(current);
        const untouched = current === kind && JSON.stringify(data) === snapshot;
        const base = requiredBase || original?.base;
        if (original && untouched && (!requiredBase || !this.restrictionFacets(original) || original.base === requiredBase)) {
            return original;
        }
        if (!data || data.type === 'simpleValue') {
            return data;
        }

        const facets = this.restrictionFacets(data);
        for (const facet of facets) {
            const known = (this.restrictionFacets(original) || []).find(item => item.type === facet.type && item.value === facet.value);
            if (known?.annotation) {
                facet.annotation = known.annotation;
            }
        }
        const defaultBase = data.type === 'bounds' ? 'xs:double' : 'xs:string';
        return {
            ...data,
            base: base || defaultBase,
            facets,
            ...(original?.annotation ? { annotation: original.annotation } : {})
        };
    }

    /**
     * Get restriction data based on type; null when nothing is filled in
     */
    getRestrictionData(kind) {
        if (kind === 'simpleValue') {
            const value = document.getElementById('restrictionValue').value.trim();
            return value ? { type: 'simpleValue', value } : null;
        }
        if (kind === 'pattern') {
            const value = document.getElementById('restrictionPattern').value.trim();
            return value ? { type: 'pattern', value } : null;
        }
        if (kind === 'enumeration') {
            const values = Array.from(document.querySelectorAll('.enum-value'), input => input.value.trim()).filter(Boolean);
            return values.length ? { type: 'enumeration', values } : null;
        }
        if (kind === 'bounds') {
            const bounds = { type: 'bounds' };
            for (const side of ['Min', 'Max']) {
                const value = document.getElementById(`bounds${side}`).value;
                if (value !== '') {
                    bounds[side.toLowerCase() + document.getElementById(`bounds${side}Type`).value] = value;
                }
            }
            return Object.keys(bounds).length > 1 ? bounds : null;
        }
        return this._value.original;
    }

    /**
     * Open modal
     */
    openModal() {
        document.getElementById('facetModalOverlay').classList.add('active');
    }

    /**
     * Close modal
     */
    closeModal() {
        document.getElementById('facetModalOverlay').classList.remove('active');
        this.currentCallback = null;
        this.currentFacetType = null;
    }

    /**
     * Escape HTML to prevent XSS
     */
    escapeHtml(text) {
        return window.BIMSafeHTML.escapeHtml(text);
    }

    escapeAttr(text) {
        return window.BIMSafeHTML.escapeAttr(text);
    }

    /**
     * Show specification modal for add/edit
     */
    showSpecificationModal(specData = {}, callback) {
        this.currentSpecCallback = callback;

        const isEdit = !!specData.name;
        document.getElementById('specModalTitle').textContent = isEdit ? t('editor.editSpec') : t('editor.addSpec');

        // Determine current cardinality based on minOccurs/maxOccurs
        let currentCardinality = 'required'; // default
        if (specData.minOccurs === '0' && specData.maxOccurs === '0') {
            currentCardinality = 'prohibited';
        } else if (specData.minOccurs === '0') {
            currentCardinality = 'optional';
        }

        const checkedVersions = (specData.ifcVersions && specData.ifcVersions.length)
            ? specData.ifcVersions
            : (specData.ifcVersion ? specData.ifcVersion.trim().split(/\s+/).filter(Boolean) : ['IFC4']);
        const isChecked = v => checkedVersions.includes(v) ? 'checked' : '';

        document.getElementById('specModalBody').innerHTML = `
            <div class="form-group">
                <label>${t('editor.specName')}</label>
                <input type="text" id="specName" value="${this.escapeAttr(specData.name || '')}" placeholder="${this.escapeAttr(t('editor.example'))} Walls Fire Rating Check">
                <small>${t('editor.specDescLabel')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.ifcVersion')}</label>
                <div class="ifc-version-checkboxes" id="specIfcVersionCheckboxes">
                    <label><input type="checkbox" name="ifcVersion" value="IFC2X3" ${isChecked('IFC2X3')}> IFC2X3</label>
                    <label><input type="checkbox" name="ifcVersion" value="IFC4" ${isChecked('IFC4')}> IFC4</label>
                    <label><input type="checkbox" name="ifcVersion" value="IFC4X3_ADD2" ${isChecked('IFC4X3_ADD2')}> IFC4X3_ADD2</label>
                </div>
                <small>${t('editor.ifcVersionDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.specCardinality')}</label>
                <select id="specCardinality">
                    <option value="required" ${currentCardinality === 'required' ? 'selected' : ''}>${t('cardinality.required')}</option>
                    <option value="optional" ${currentCardinality === 'optional' ? 'selected' : ''}>${t('cardinality.optional')}</option>
                    <option value="prohibited" ${currentCardinality === 'prohibited' ? 'selected' : ''}>${t('cardinality.prohibited')}</option>
                </select>
                <small>${t('editor.specCardinalityDesc')}</small>
            </div>

            <div class="form-group">
                <label>${t('editor.descriptionOptional')}</label>
                <textarea id="specDescription" rows="3" placeholder="${t('editor.detailedDesc')}">${this.escapeHtml(specData.description || '')}</textarea>
            </div>
        `;

        this.openSpecificationModal();
    }

    /**
     * Get cardinality description text
     */


    /**
     * Get facet cardinality description text
     */
    getFacetCardinalityDescription(cardinality) {
        switch (cardinality) {
            case 'required':
                return t('cardinality.facetRequiredDesc');
            case 'optional':
                return t('cardinality.facetOptionalDesc');
            case 'prohibited':
                return t('cardinality.facetProhibitedDesc');
            default:
                return '';
        }
    }

    /**
     * Get facet cardinality field HTML (only for requirements section)
     */
    getFacetCardinalityField(currentCardinality = 'required', allowOptional = true) {
        // Only show cardinality for requirements section, not applicability
        if (this.currentSection !== 'requirements') {
            return '';
        }

        return `
            <div class="form-group facet-cardinality-group">
                <label>${t('cardinality.facetLabel')}</label>
                <select id="facetCardinality" onchange="idsEditorModals.updateFacetCardinalityDescription()">
                    <option value="required" ${currentCardinality === 'required' ? 'selected' : ''}>${t('cardinality.required')}</option>
                    ${allowOptional ? `<option value="optional" ${currentCardinality === 'optional' ? 'selected' : ''}>${t('cardinality.optional')}</option>` : ''}
                    <option value="prohibited" ${currentCardinality === 'prohibited' ? 'selected' : ''}>${t('cardinality.prohibited')}</option>
                </select>
                <small id="facetCardinalityDesc">${this.getFacetCardinalityDescription(currentCardinality)}</small>
            </div>
        `;
    }

    /**
     * Update facet cardinality description when selection changes
     */
    updateFacetCardinalityDescription() {
        const cardinality = document.getElementById('facetCardinality').value;
        document.getElementById('facetCardinalityDesc').textContent = this.getFacetCardinalityDescription(cardinality);
    }

    /**
     * Update cardinality description when selection changes
     */


    /**
     * Save specification data
     */
    saveSpecification() {
        const name = document.getElementById('specName').value.trim();
        if (!name) {
            alert(t('editor.specNameRequired'));
            return;
        }

        const checked = [...document.querySelectorAll('#specIfcVersionCheckboxes input[name="ifcVersion"]:checked')]
            .map(el => el.value);
        if (checked.length === 0) {
            alert(t('editor.ifcVersion.required'));
            return;
        }

        const cardinality = document.getElementById('specCardinality')?.value || 'required';
        const occurs = {
            required:   { minOccurs: '1', maxOccurs: 'unbounded' },
            optional:   { minOccurs: '0', maxOccurs: 'unbounded' },
            prohibited: { minOccurs: '0', maxOccurs: '0' }
        }[cardinality];

        const specData = {
            name: name,
            ifcVersion: checked.join(' '),
            ifcVersions: checked,
            description: document.getElementById('specDescription').value.trim(),
            minOccurs: occurs.minOccurs,
            maxOccurs: occurs.maxOccurs
        };

        if (this.currentSpecCallback) {
            this.currentSpecCallback(specData);
        }

        this.closeSpecificationModal();
    }

    /**
     * Open specification modal
     */
    openSpecificationModal() {
        document.getElementById('specificationModalOverlay').classList.add('active');
    }

    /**
     * Close specification modal
     */
    closeSpecificationModal() {
        document.getElementById('specificationModalOverlay').classList.remove('active');
        this.currentSpecCallback = null;
    }

    /**
     * Initialize searchable dictionary filter autocomplete.
     * Loads dictionaries once, then filters client-side.
     *
     * @param {string} containerId   - container element id
     * @param {string} hiddenInputId - hidden input id that stores the chosen dictionary URI
     * @param {Function} [getDefault] - optional `(dictionaries) => dict|null` selector used to
     *                                  pre-select a default dictionary when the modal opens
     */
    async _initDictionaryFilter(containerId, hiddenInputId, getDefault = null) {
        const container = document.getElementById(containerId);
        const hiddenInput = document.getElementById(hiddenInputId);
        if (!container || !hiddenInput) {
            return;
        }

        if (!this._dictionaryCache) {
            try {
                this._dictionaryCache = await BsddApi.getDictionaries();
            } catch (e) {
                console.warn('Failed to load bSDD dictionaries:', e);
                this._dictionaryCache = [];
            }
        }

        const dictionaries = this._dictionaryCache;
        const dictDisplay = (d) => `${d.name} (${d.version})`;

        new BsddAutocomplete({
            container: container,
            inputId: hiddenInputId + '_search',
            placeholder: t('bsdd.allDictionaries'),
            initialValue: '',
            onSearch: (query) => {
                const lowerQuery = query.toLowerCase();
                return Promise.resolve(
                    dictionaries
                        .filter(d => d.name.toLowerCase().includes(lowerQuery) ||
                                     (d.version || '').toLowerCase().includes(lowerQuery))
                        .map(d => ({
                            name: dictDisplay(d),
                            code: '',
                            uri: d.uri,
                            dictionaryName: d.name
                        }))
                );
            },
            onSelect: (item) => {
                hiddenInput.value = item.uri;
                const si = document.getElementById(hiddenInputId + '_search');
                if (si) {
                    si.classList.add('bsdd-filter-active');
                }
            }
        });

        const searchInput = document.getElementById(hiddenInputId + '_search');
        if (!searchInput) {
            return;
        }

        const setActive = (active) => {
            searchInput.classList.toggle('bsdd-filter-active', active);
        };

        // Auto-resolve typed text against the cached dictionary list.
        // Why: the click-only onSelect path loses the filter when users type and Tab/Enter away.
        const resolveFromText = () => {
            if (hiddenInput.value) {
                return;
            }
            const text = searchInput.value.trim();
            if (!text) {
                return;
            }
            const lower = text.toLowerCase();
            const match = dictionaries.find(d =>
                dictDisplay(d).toLowerCase() === lower ||
                d.name.toLowerCase() === lower
            );
            if (match) {
                hiddenInput.value = match.uri;
                searchInput.value = dictDisplay(match);
                setActive(true);
            }
        };

        searchInput.addEventListener('input', () => {
            const text = searchInput.value.trim();
            if (!text) {
                hiddenInput.value = '';
                setActive(false);
                return;
            }
            // Invalidate the stored URI if the user has edited away from the resolved name.
            if (hiddenInput.value) {
                const current = dictionaries.find(d => d.uri === hiddenInput.value);
                if (current && text !== dictDisplay(current)) {
                    hiddenInput.value = '';
                    setActive(false);
                }
            }
        });

        // Delay blur resolution so a click on a dropdown item gets to fire onSelect first.
        searchInput.addEventListener('blur', () => {
            setTimeout(resolveFromText, 150);
        });

        // Defer Enter resolution so BsddAutocomplete's own Enter (select highlighted) wins first.
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                setTimeout(resolveFromText, 0);
            }
        });

        if (getDefault && !hiddenInput.value) {
            const match = getDefault(dictionaries);
            if (match) {
                hiddenInput.value = match.uri;
                searchInput.value = dictDisplay(match);
                setActive(true);
            }
        }
    }

    /**
     * Find the bSDD IFC dictionary matching the editor's current IFC version.
     */
    _findIfcDictionary(dictionaries) {
        const v = pickPsetLookupVersion(this.currentIfcVersion);
        const versionMap = {
            'IFC4X3_ADD2': '4.3',
            'IFC4': '4.0',
            'IFC2X3': '2.3'
        };
        const target = versionMap[v];
        if (!target) {
            return null;
        }
        return dictionaries.find(d => d.name === 'IFC' && d.version === target) || null;
    }
}

// Create global instance
window.idsEditorModals = new IDSEditorModals();
